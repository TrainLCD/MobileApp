//! Evidence for the first unlocated stop only. A late subscription may
//! mistake braking for departure, so the calibrated axis alone cannot tell
//! which way the train is moving. No synthetic departure or ETA is emitted.
use super::{
    detector::{Phase, Step},
    features::*,
    *,
};

#[derive(Default, Clone, Copy)]
pub(super) struct Evidence {
    pub hold: bool,
    pub deferred: bool,
    pub longer: bool,
    pub fading: bool,
    pub after_handling: bool,
    pub rebound: bool,
    pub corroborated: bool,
}

#[derive(Default)]
pub(super) struct MidLeg {
    start: Option<f64>,
    partial_at: Option<f64>,
    history_start: Option<f64>,
    quiet_since: Option<f64>,
    last_rest: Option<f64>,
    last_score: Option<f64>,
    vote: Option<f64>,
    prior: bool,
    accelerating_peak: Option<f64>,
    smooth_peak: Option<(f64, f64)>,
    handling: bool,
}

impl MidLeg {
    // Android may send the same acceleration again with the missing gyro.
    // A full sample cannot resolve two different or unknown timestamps.
    pub fn note_partial(&mut self, time: Option<f64>, first: bool) {
        if first {
            self.partial_at = time;
        } else if self.partial_at != time {
            self.partial_at = None;
        }
    }

    pub fn observe(
        &mut self,
        s: &Step,
        previous: Phase,
        due: bool,
        shaking: bool,
        complete_ms: f64,
    ) -> Evidence {
        let start = s.leg.and_then(|leg| leg.mid_leg_start_ms);
        if start != self.start {
            *self = Self {
                start,
                ..Self::default()
            };
        }
        let (Some(start), Some(leg)) = (start, s.leg) else {
            return Evidence::default();
        };
        let t = s.sample.time_ms;
        if complete_ms == 0. && (self.partial_at.take() != Some(t) || s.gap > GAP_MS) {
            self.history_start = Some(t);
        }
        // Quiet at subscription can be a platform wait. Later, a smooth
        // stretch of track alone is not evidence that we stopped.
        if previous == Phase::Waiting
            && t - start >= REST_WINDOW
            && (t - start <= REST_WINDOW + GAP_MS
                || self.quiet_since.is_some()
                || self.last_rest.is_some()
                || (due && s.p >= Some(0.5)))
            && low_vibration(s.frames)
        {
            // A single quiet window can occur while coasting. Require
            // two windows or a simultaneous stop vote to infer a platform.
            let since = *self.quiet_since.get_or_insert(t);
            if t - since >= REST_WINDOW || s.p >= Some(0.5) {
                self.last_rest = Some(t);
            }
        } else if previous == Phase::Waiting {
            self.quiet_since = None;
        }
        let Some(departure) = leg.departure_ms else {
            return Evidence::default();
        };
        if previous != Phase::Running
            || leg.eta_seconds <= Some(0.)
            || start > departure
            || departure > t
            || complete_ms < 16000.
        {
            return Evidence::default();
        }
        let now = t / 1000.;
        let Some(p) = s.p else {
            let elapsed = t - start;
            // The release forest uses 16 seconds. Never query the primary
            // model with a partial 24-second history.
            if (16000. ..BRAKE_MEMORY).contains(&elapsed)
                && self.last_rest.is_none()
                && (elapsed / 500.).floor() > ((elapsed - s.gap) / 500.).floor()
                && release_probability(s.frames).is_some_and(|rest| {
                    mid_leg_brake(s.frames, now, rest, false, false, elapsed / 1000.)
                        == MidLegBrake::Rebound
                })
            {
                return Evidence {
                    rebound: true,
                    ..Evidence::default()
                };
            }
            return Evidence::default();
        };
        // The 24 s history can cross a partial callback only if the same
        // sample was completed. Still require a fresh 16 s rest vote and
        // the brake reversal, independent of any phone-handling evidence.
        let repaired = complete_ms < BRAKE_MEMORY;
        if repaired
            && (self.history_start.is_none_or(|at| t - at < BRAKE_MEMORY)
                || p < 0.5
                || s.rest < Some(0.5))
        {
            return Evidence::default();
        }
        let at_rest = self
            .last_rest
            .is_some_and(|rest| departure - rest < VIBRATION_MS);
        let first = if at_rest {
            departure
        } else {
            self.last_rest.unwrap_or(start)
        };
        let early = !leg.in_window(t, first);
        if early && at_rest {
            return Evidence::default();
        }
        let continuous = self.last_score.is_some_and(|at| t - at <= SCORE_GAP);
        self.last_score = Some(t);
        if !continuous || s.magnetic_active {
            self.vote = None;
            self.smooth_peak = None;
            self.accelerating_peak = None;
            self.handling = false;
        }
        let after_handling = self.handling && !shaking && s.rest >= Some(0.7) && s.veto.is_none();
        self.handling = shaking;
        if p < 0.5 || shaking {
            self.vote = None;
        } else {
            self.vote.get_or_insert(t);
        }
        // A high score while force is still coherent is not a stop. Keep
        // it only while the models still favor rest, never across a gap.
        if shaking
            || s.rest < Some(0.5)
            || self
                .accelerating_peak
                .is_some_and(|at| t - at > BRAKE_WINDOW)
        {
            self.accelerating_peak = None;
        } else if !s.magnetic_active && s.sustained && p >= STOP_PROBABILITY {
            self.accelerating_peak = Some(t);
        }
        if s.veto.is_some()
            || shaking
            || s.sustained
            || p < 0.5
            || self
                .smooth_peak
                .is_some_and(|(_, last)| t - last > REST_WINDOW)
        {
            self.smooth_peak = None;
        }
        let smooth =
            s.veto.is_none() && smooth_acceleration(s.frames, now, self.smooth_peak.is_some());
        if smooth && !shaking && !s.sustained && p >= STOP_PROBABILITY {
            let (since, last) = self.smooth_peak.get_or_insert((t, t));
            if t - *last > SCORE_GAP {
                *since = t;
            }
            *last = t;
        }
        let deferred = self
            .smooth_peak
            .is_some_and(|(first, last)| last - first >= 1000.);
        let continuing = continuing_acceleration(s.frames, now);
        let hold = shaking || smooth || continuing;
        let scored = self.accelerating_peak.is_some() && p >= 0.5;
        // The braking interval can leave the rolling window while the
        // primary score is accumulating. Retain it only for this streak.
        self.prior = !shaking
            && !s.magnetic_active
            && p >= STOP_PROBABILITY
            && ((continuous && self.prior) || prior_acceleration(s.frames, now));
        let prior = self.prior;
        // An isolated peak without an independent motion or field vote
        // needs the full vibration evidence window.
        let eased = settled(s.frames, now);
        let weak_rest = s.rest < Some(0.5);
        let longer = s.veto.is_none()
            && !deferred
            && ((!prior && (early || weak_rest))
                || (!eased && weak_rest)
                || (early && s.rest <= Some(0.2)));
        let mut evidence = Evidence {
            hold,
            longer,
            deferred,
            after_handling,
            ..Evidence::default()
        };
        if s.magnetic_active
            || shaking
            || continuing
            || (early && self.last_rest.is_some())
            || (smooth && !scored)
        {
            return evidence;
        }

        let lasting = self.vote.is_some_and(|at| t - at >= 1000.);
        let brake = mid_leg_brake(s.frames, now, p, lasting, scored, BRAKE_MEMORY / 1000.);
        evidence.rebound = brake == MidLegBrake::Rebound;
        if at_rest || repaired {
            return evidence;
        }
        let quiet =
            horizontal(since(s.frames, now - BRAKE_WINDOW / 1000.)).norm() < DEPARTURE_ACCEL / 2.;
        // Resume the held streak only after the smooth force has died
        // away and both models still favor a stop.
        evidence.fading = brake == MidLegBrake::Fading || (deferred && quiet && !weak_rest);
        evidence.corroborated = !hold
            && !s.sustained
            && (p >= STOP_PROBABILITY || deferred)
            && (eased || !weak_rest)
            && ((longer && quiet)
                || (prior && evidence.fading)
                || ((!early || s.rest > Some(0.2))
                    && (prior || s.rest >= Some(0.5) || evidence.fading || deferred)));
        evidence
    }
}
