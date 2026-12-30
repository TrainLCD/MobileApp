use super::{detector::Step, features::*, *};
use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_4, PI};

// serde_json encodes the never-observed timestamps as null.
fn timestamp<'de, D: serde::Deserializer<'de>>(input: D) -> Result<f64, D::Error> {
    Ok(Option::<f64>::deserialize(input)?.unwrap_or(f64::NEG_INFINITY))
}

#[derive(Serialize, Deserialize)]
struct Deferred {
    departure: f64,
    expires: f64,
    last: f64,
    #[serde(deserialize_with = "timestamp")]
    peak: f64,
}
#[derive(Serialize, Deserialize)]
struct ScoredBrake {
    start: f64,
    end: f64,
    last: f64,
    peak: f64,
    aligned: bool,
    attitude: Option<Rotation>,
    direction: Option<Vector>,
    turn: f64,
    rebound: Option<f64>,
    settled: Option<f64>,
}
#[derive(Serialize, Deserialize)]
struct VetoedBrake {
    time: f64,
    attitude: Option<Rotation>,
    handled: bool,
}
#[derive(Serialize, Deserialize)]
struct Release {
    since: f64,
    peak: f64,
    settled: Option<f64>,
}
struct Force {
    stable: bool,
    braking: bool,
    releasing: bool,
    along: f64,
    average: Vector,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Brake {
    axis: Vector,
    up: Vector,
    #[serde(deserialize_with = "timestamp")]
    brake_ms: f64,
    deferred: Option<Deferred>,
    scored: Option<ScoredBrake>,
    vetoed: Option<VetoedBrake>,
    veto_since: Option<f64>,
    after_veto: Option<Release>,
    release: Option<f64>,
    peak: f64,
    #[serde(deserialize_with = "timestamp")]
    high: f64,
    high_since: Option<f64>,
    agreement_at: Option<f64>,
    pub pressure_eligible: bool,
}

impl ScoredBrake {
    fn observe(&mut self, recent: &[Frame], t: f64, axis: Vector) {
        let start = t / 1000. - 1.;
        let mut turn = 0.;
        for pair in recent.windows(2) {
            let seconds = pair[1].seconds;
            let previous = pair[0].seconds;
            let rate = pair[1].signals[2] * PI / 180.;
            if seconds > self.last / 1000. {
                self.turn += rate * (seconds - previous.max(self.last / 1000.))
            }
            if seconds > start {
                turn += rate * (seconds - previous.max(start))
            }
        }
        if self.rebound.is_some() {
            return;
        }
        let rows = since(recent, start);
        if rows.len() < 4 {
            return;
        }
        let force = horizontal(rows);
        let along = force.dot(axis);
        if along.abs() < DEPARTURE_ACCEL || along.abs() <= force.norm() * FRAC_1_SQRT_2 {
            return;
        }
        let attitude = recent.last().and_then(|r| r.attitude);
        if along < 0. {
            self.direction = Some(force);
            self.attitude = attitude;
            self.turn = turn;
        } else if let Some(direction) = self.direction
            && t - self.end >= BRAKE_WINDOW
        {
            let possible = if self.attitude.is_some() {
                self.turn.max(attitude_change(self.attitude, attitude))
            } else {
                self.turn
            };
            if angle(direction, force) - possible > FRAC_PI_4 {
                self.rebound = Some(t);
                self.attitude = attitude;
                self.turn = 0.;
            }
        }
    }
}

impl Brake {
    pub fn new(axis: Vector, up: Vector) -> Self {
        Self {
            axis,
            up,
            brake_ms: f64::NEG_INFINITY,
            deferred: None,
            scored: None,
            vetoed: None,
            veto_since: None,
            after_veto: None,
            release: None,
            peak: 0.,
            high: f64::NEG_INFINITY,
            high_since: None,
            agreement_at: None,
            pressure_eligible: false,
        }
    }
    pub fn defer(&mut self, s: &Step) -> bool {
        let t = s.sample.time_ms;
        if t - self.brake_ms > REST_WINDOW || s.up.dot(self.up) < 0.85 {
            return false;
        }
        let Some(departure) = s.leg.and_then(|l| l.eligible(t)) else {
            return false;
        };
        if departure > self.brake_ms
            || horizontal(since(s.frames, (t - BRAKE_WINDOW) / 1000.)).dot(self.axis) >= 0.
        {
            return false;
        }
        // A continuing brake cannot extend the first deadline.
        if let Some(d) = self.deferred.as_mut().filter(|d| d.departure == departure) {
            if t <= d.expires {
                d.last = t;
                d.peak = f64::NEG_INFINITY
            }
        } else {
            self.deferred = Some(Deferred {
                departure,
                expires: t + BRAKE_MEMORY,
                last: t,
                peak: f64::NEG_INFINITY,
            });
        }
        true
    }
    fn kept_axes(&self, recent: &[Frame]) -> bool {
        let Some(reference) = self.vetoed.as_ref().and_then(|v| v.attitude) else {
            return false;
        };
        let mut turn = 0.;
        recent.len() >= 8
            && recent.iter().enumerate().all(|(i, f)| {
                if i > 0 && f.signals[2] > MAX_ROTATION {
                    turn += f.signals[2] * (f.seconds - recent[i - 1].seconds)
                }
                turn < HANDLING_DEGREES
                    && attitude_change(Some(reference), f.attitude) <= HANDLING_DEGREES * PI / 180.
            })
    }
    fn settled_release(&mut self, t: f64, force: &Force, quiet: bool) -> bool {
        let Some(veto) = self.vetoed.as_ref().filter(|_| force.releasing) else {
            self.after_veto = None;
            return false;
        };
        let r = self.after_veto.get_or_insert(Release {
            since: t,
            peak: force.along,
            settled: None,
        });
        r.peak = r.peak.max(force.along);
        if quiet && force.along < r.peak {
            r.settled.get_or_insert(t);
        } else {
            r.settled = None
        }
        r.since - veto.time >= BRAKE_WINDOW
            && t - r.since >= BRAKE_WINDOW
            && r.peak >= DEPARTURE_ACCEL
            && r.settled.is_some_and(|start| t - start >= 1000.)
    }
    fn independent_release(&self, frames: &[Frame], force: Vector) -> bool {
        let start = (self.brake_ms - BRAKE_WINDOW) / 1000.;
        let end = self.brake_ms / 1000.;
        if frames[0].seconds > start {
            return false;
        }
        let observed = since(frames, start);
        let brake = &observed[..observed.partition_point(|f| f.seconds <= end)];
        if brake.len() < 8 || brake[brake.len() - 1].seconds != end {
            return false;
        }
        let reference = brake[brake.len() - 1].attitude;
        let mut turn = 0.;
        let mut excursion: f64 = 0.;
        let mut previous = start;
        for f in observed {
            turn += f.signals[2] * (f.seconds - previous) * PI / 180.;
            previous = f.seconds;
            if reference.is_some() {
                excursion = excursion.max(attitude_change(reference, f.attitude))
            }
        }
        angle(horizontal(brake), force) - turn.max(excursion) > FRAC_PI_4
    }
    fn scored_brake(&mut self, s: &Step, recent: &[Frame], p: f64, force: &Force) -> bool {
        let t = s.sample.time_ms;
        if self.scored.as_ref().is_some_and(|b| {
            t - b.last > SCORE_GAP || t - b.rebound.unwrap_or(b.end) > BRAKE_MEMORY
        }) {
            self.scored = None
        }
        if let Some(b) = &mut self.scored {
            b.observe(recent, t, self.axis)
        }
        if force.stable && s.sustained && force.along < -DEPARTURE_ACCEL {
            if self.scored.as_ref().is_none_or(|b| t - b.end > SCORE_GAP) {
                self.scored = Some(ScoredBrake {
                    start: t,
                    end: t,
                    last: t,
                    peak: p,
                    aligned: force.braking,
                    attitude: None,
                    direction: None,
                    turn: 0.,
                    rebound: None,
                    settled: None,
                });
            }
            if let Some(b) = &mut self.scored {
                b.end = t;
                b.last = t;
                b.peak = b.peak.max(p);
                b.aligned |= force.braking;
            }
            return false;
        }
        let Some(b) = &mut self.scored else {
            return false;
        };
        b.last = t;
        if !b.aligned
            || b.end - b.start < BRAKE_WINDOW
            || b.peak < 0.5
            || t - b.end < BRAKE_WINDOW
            || b.rebound.is_none()
        {
            return false;
        }
        if b.settled.is_some() && s.sustained {
            self.scored = None;
            return false;
        }
        if force.stable && force.average.norm() < DEPARTURE_ACCEL && mean_force(recent) < SUSTAINED
        {
            b.settled.get_or_insert(t);
        } else {
            b.settled = None
        }
        let at_rest =
            b.peak >= STOP_PROBABILITY && b.settled.is_some_and(|start| t - start >= BRAKE_WINDOW);
        let fading = force.releasing
            && self
                .release
                .is_some_and(|r| r >= b.end + BRAKE_WINDOW && t - r >= BRAKE_WINDOW)
            && self.peak >= SUSTAINED
            && b.turn < FRAC_PI_4
            && (b.attitude.is_none()
                || attitude_change(b.attitude, recent.last().and_then(|f| f.attitude)) < FRAC_PI_4)
            && force.along < self.peak;
        (at_rest || fading)
            && settled(s.frames, t / 1000.)
            && s.leg
                .and_then(|l| l.eligible(t))
                .is_some_and(|d| d <= b.start)
            && (at_rest || release_probability(s.frames) >= Some(0.5))
    }

    // Keep magnetic-veto history separate from the motion-only brake.
    fn track_veto(&mut self, s: &Step, recent: &[Frame], same_tilt: bool, braking: bool) {
        let t = s.sample.time_ms;
        if self
            .vetoed
            .as_ref()
            .is_some_and(|v| t - v.time > BRAKE_MEMORY)
        {
            self.vetoed = None
        }
        let spike = recent.iter().any(|r| r.signals[2] > MAX_ROTATION);
        if spike && let Some(v) = &mut self.vetoed {
            v.handled = true
        }
        let keep = same_tilt
            && s.veto.is_some()
            && recent.len() >= 8
            && ((!spike && !self.vetoed.as_ref().is_some_and(|v| v.handled))
                || self.kept_axes(recent));
        if !keep {
            self.vetoed = None
        }
        if !braking || !keep {
            self.veto_since = None;
            return;
        }
        let start = *self.veto_since.get_or_insert(t);
        if t - start >= BRAKE_WINDOW {
            if self
                .vetoed
                .as_ref()
                .is_none_or(|v| !spike && start - v.time >= BRAKE_WINDOW)
            {
                self.vetoed = Some(VetoedBrake {
                    time: t,
                    attitude: None,
                    handled: false,
                });
            }
            if let Some(v) = &mut self.vetoed {
                if !v.handled {
                    v.attitude = recent.last().and_then(|f| f.attitude)
                }
                v.time = t;
            }
        }
    }
    pub fn confirms(&mut self, s: &Step, p: f64, overdue: bool) -> bool {
        self.pressure_eligible = false;
        let t = s.sample.time_ms;
        let recent = since(s.frames, (t - BRAKE_WINDOW) / 1000.);
        let same_tilt = s.up.dot(self.up) >= 0.85;
        if !same_tilt || s.veto == Some(true) {
            self.brake_ms = f64::NEG_INFINITY
        }
        let stable = same_tilt && stable_rotation(recent);
        let average = horizontal(recent);
        let along = average.dot(self.axis);
        let lateral = (average - self.axis * along).norm();
        let braking = stable && along < -DEPARTURE_ACCEL && lateral < -along;
        if let Some(d) = &mut self.deferred {
            if !stable
                || s.veto.is_some()
                || (braking && t - self.brake_ms > REST_WINDOW)
                || s.leg.and_then(|l| l.eligible(t)) != Some(d.departure)
            {
                self.deferred = None
            } else if s.sustained || t > d.expires {
                d.peak = f64::NEG_INFINITY
            } else {
                if t > d.last && p >= 0.5 {
                    d.peak = t
                }
                if t - d.peak <= REST_WINDOW && low_vibration(s.frames) {
                    return true;
                }
            }
        }
        let releasing = stable && along > 0.2 && lateral < along;
        let force = Force {
            stable,
            braking,
            releasing,
            along,
            average,
        };
        self.track_veto(s, recent, same_tilt, braking);
        if braking && s.veto != Some(true) {
            self.brake_ms = t
        }
        if !same_tilt
            || s.veto.is_some()
            || !s.leg.is_some_and(|l| {
                l.tracks_departure && l.distance_m.is_none() && l.eta_seconds > Some(0.)
            })
        {
            self.scored = None;
        } else if self.scored_brake(s, recent, p, &force) {
            return true;
        }
        if self.settled_release(t, &force, s.quiet)
            && (p >= 0.5 || release_probability(s.frames) >= Some(0.5))
        {
            return true;
        }
        if !releasing || s.veto == Some(true) || t - self.brake_ms > BRAKE_MEMORY {
            self.release = None;
            self.peak = 0.;
            self.high = f64::NEG_INFINITY;
            self.high_since = None;
            self.agreement_at = None;
            return false;
        }
        let start = *self.release.get_or_insert(t);
        self.peak = self.peak.max(along);
        if p >= STOP_PROBABILITY {
            if self.high_since.is_none() || t - self.high > SCORE_GAP {
                self.high_since = Some(t);
                self.agreement_at = Some(t)
            }
            self.high = t;
        } else if p < 0.5 {
            self.high_since = None
        }
        // The primary peak can fall between two scores. A shorter peak
        // needs two high votes and uninterrupted agreement from both
        // models for the entire release window.
        self.agreement_at = self
            .agreement_at
            .filter(|last| t - last <= SCORE_GAP && p >= 0.5 && s.rest >= Some(0.5))
            .map(|_| t);
        if t - start < BRAKE_WINDOW || self.peak < DEPARTURE_ACCEL {
            return false;
        }
        if self.peak >= SUSTAINED
            && along < SUSTAINED
            && self.high_since.is_some_and(|h| {
                self.high - h >= 1000.
                    || (self.high > h && self.agreement_at.is_some() && t - h >= BRAKE_WINDOW)
            })
            && t - self.high <= BRAKE_WINDOW
            && p >= 0.5
            && settled(s.frames, t / 1000.)
            && s.leg
                .and_then(|l| l.eligible(t))
                .is_some_and(|d| d <= self.brake_ms)
            && self.independent_release(s.frames, average)
            && release_probability(s.frames) >= Some(0.5)
        {
            return true;
        }
        self.pressure_eligible = along < DEPARTURE_ACCEL && along < self.peak && p >= 0.5;
        (along < DEPARTURE_ACCEL && t - self.high <= 1000. && p >= 0.5)
            || (overdue && along < self.peak && release_probability(s.frames) >= Some(0.5))
    }
}
