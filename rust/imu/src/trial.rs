use super::{detector::*, features::*, *};
use Phase::*;

const ROTATION_FIELD_CUTOFF: f64 = 20.;
const FIELD_CUTOFF: f64 = 1.4281582368892662;
const PRESSURE_WAVE: f64 = 0.65;
const STABLE_RANGE: f64 = 0.08;
const SETTLED_RANGE: f64 = 0.06;
const DEPARTURE_WAVE: f64 = 0.3;
const POST_TURN_REST: f64 = BRAKE_MEMORY / 3.;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
enum Status {
    Missing,
    Warming,
    Stale,
    Variable,
    Stable,
}
use Status::*;
#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct Evidence {
    status: Status,
    sample_sensor_ms: Option<f64>,
    pressure_hpa: Option<f64>,
    range_hpa: Option<f64>,
}

// Missing evidence with assistance enabled is distinct from disabling assistance.
#[derive(Deserialize, Serialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pressure {
    series: Option<u64>,
    evidence: Option<Evidence>,
    recent: Option<f64>,
    delivered: Option<f64>,
}
type PressureReading = (f64, f64, Option<f64>, Option<bool>, bool);
impl Pressure {
    pub(super) fn from_reading(
        series: Option<u64>,
        reading: Option<PressureReading>,
        recent: Option<f64>,
        delivered: Option<f64>,
    ) -> Self {
        let evidence = series.map(|_| match reading {
            Some((t, p, range, stable, stale)) => Evidence {
                status: if stale {
                    Stale
                } else {
                    match stable {
                        None => Warming,
                        Some(true) => Stable,
                        Some(false) => Variable,
                    }
                },
                sample_sensor_ms: Some(t),
                pressure_hpa: Some(p),
                range_hpa: range,
            },
            None => Evidence {
                status: Missing,
                sample_sensor_ms: None,
                pressure_hpa: None,
                range_hpa: None,
            },
        });
        Self {
            series,
            evidence,
            recent,
            delivered,
        }
    }

    fn variable(&self) -> bool {
        self.evidence.is_some_and(|e| e.status == Variable)
    }
    fn below_wave(&self) -> bool {
        self.evidence.is_some_and(|e| {
            matches!(e.status, Stable | Variable) && e.range_hpa.is_some_and(|r| r < DEPARTURE_WAVE)
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum TunnelStop {
    PressureOnly,
    ScoredRebound,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    time_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    acceleration_start_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vibration_start_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    guarded_restart_start_ms: Option<f64>,
    baseline: Phase,
    magnetic: Phase,
    pub(super) guarded_restart: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    assisted_phase: Option<Phase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    barometer: Option<Evidence>,
    pub(super) stop_probability: Option<f64>,
    magnetic_sd: Option<f64>,
    veto_evidence: bool,
    guarded_magnetic_veto: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    resumed_unassisted: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    comparison_changed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pressure_assist_enabled: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pressure_release_confirmed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    tunnel_stop: Option<TunnelStop>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    brake_release_confirmed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    mid_leg_stop_confirmed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    recovery_stop_candidate: bool,
}

#[derive(Serialize, Deserialize)]
struct PlatformRest {
    departure: f64,
    since: f64,
    pressure_since: f64,
    last: f64,
}
#[derive(Serialize, Deserialize)]
struct HandlingScore {
    time: f64,
    pressure_time: f64,
    range: f64,
    // Older engine checkpoints only carry the settled flag.
    short_range_settled: bool,
    short_range: Option<f64>,
    eta_seconds: f64,
    rotating: bool,
    quiet: bool,
    horizontal: f64,
    stop: f64,
    rest: f64,
}

#[derive(Serialize, Deserialize)]
struct HandlingStop {
    departure: f64,
    field_time: f64,
    scores: Vec<HandlingScore>,
}

impl HandlingStop {
    // If a wave still occupies the 15 s window, each new reading must
    // remove more of that range than the entire recent variation.
    fn receding_wave(&self) -> bool {
        self.scores[0].short_range_settled
            && self.scores.iter().enumerate().all(|(i, v)| {
                v.short_range.is_some_and(|r| {
                    r < DEPARTURE_WAVE
                        && (i == 0
                            || v.pressure_time == self.scores[i - 1].pressure_time
                            || v.range + r < self.scores[i - 1].range)
                })
            })
    }

    fn corroborated(&self, frames: &[Frame], prior_force: Option<[f64; 2]>) -> bool {
        let scores = &self.scores;
        let n = scores.len();
        if n < 2 {
            return false;
        }
        let last = &scores[n - 1];
        let previous = &scores[n - 2];
        let mean_rest = scores.iter().map(|v| v.rest).sum::<f64>() / n as f64;
        if !last.rotating
            || !previous.rotating
            || last.time - scores[0].time < BRAKE_WINDOW
            || last.pressure_time <= scores[0].pressure_time
            || last.horizontal >= SUSTAINED
            || mean_rest < 0.5
        {
            return false;
        }
        // The approach may still be in the 15 s range. Require two seconds
        // on both sensor clocks before using the shorter window.
        if last.pressure_time - scores[0].pressure_time >= BRAKE_WINDOW
            && scores
                .iter()
                .all(|v| v.rotating && v.horizontal < SUSTAINED)
        {
            let after_eta = (scores[0].pressure_time - self.departure) / 1000. >= last.eta_seconds;
            let short_settled = scores.iter().all(|v| v.short_range_settled);
            // A brief pressure plateau can overlap braking. Check the
            // horizontal force at both supporting scores.
            if short_settled
                && after_eta
                && last.stop >= 0.5
                && previous.stop >= 0.5
                && last.horizontal < DEPARTURE_ACCEL
                && previous.horizontal < DEPARTURE_ACCEL
            {
                return true;
            }
            // Before ETA both models must agree throughout a decline
            // across the departure threshold.
            if short_settled
                && scores[0].range >= DEPARTURE_WAVE
                && last.range < DEPARTURE_WAVE
                && scores
                    .iter()
                    .all(|v| v.stop >= STOP_PROBABILITY && v.rest >= 0.7)
                && scores
                    .windows(2)
                    .all(|w| w[0].pressure_time == w[1].pressure_time || w[1].range < w[0].range)
            {
                return true;
            }
            // Rotation can mask the stop score throughout a gradual release.
            if after_eta
                && let Some(direction) = prior_force
                && mean_rest >= 0.7
                && scores
                    .iter()
                    .all(|v| v.rest >= 0.5 && v.horizontal < DEPARTURE_ACCEL)
                && ((short_settled && scores.iter().all(|v| v.range < DEPARTURE_WAVE))
                    || self.receding_wave())
                && projected_release(
                    frames,
                    last.time / 1000.,
                    ProjectedRelease::GradualBrake(direction),
                )
            {
                return true;
            }
        }
        // Do not mix a wider range into the other handling paths.
        if scores.iter().any(|v| v.range >= DEPARTURE_WAVE) {
            return false;
        }
        (last.quiet && previous.quiet && scores.iter().all(|v| v.horizontal < DEPARTURE_ACCEL))
            || (scores.iter().all(|v| v.rotating)
                && (scores.iter().all(|v| v.range <= SETTLED_RANGE)
                    || (scores.iter().all(|v| v.rest >= 0.7 && v.stop >= 0.5)
                        && scores.iter().map(|v| v.stop).sum::<f64>() / n as f64
                            >= STOP_PROBABILITY)))
    }
}

impl Tunnel {
    fn handling_stop(
        &mut self,
        s: &Step,
        baro: Evidence,
        pressure: &Pressure,
        context: &TunnelContext,
        field: f64,
        stop: f64,
    ) -> bool {
        let t = s.sample.time_ms;
        let (Some(departure), Some(eta_seconds)) = (
            s.leg
                .and_then(|l| l.eligible(t))
                .filter(|d| t - d >= BRAKE_MEMORY && t - context.run_start >= BRAKE_MEMORY),
            s.leg.and_then(|l| l.eta_seconds),
        ) else {
            self.handling = None;
            return false;
        };
        if field > ROTATION_FIELD_CUTOFF {
            self.handling = Some(HandlingStop {
                departure,
                field_time: t,
                scores: Vec::new(),
            });
            return false;
        }
        let Some(candidate) = self
            .handling
            .as_mut()
            .filter(|c| c.departure == departure && t - c.field_time <= BRAKE_MEMORY)
        else {
            self.handling = None;
            return false;
        };
        let scores = &mut candidate.scores;
        let (Some(rest), Some(pressure_time), Some(range), Some(horizontal)) = (
            s.rest.filter(|r| *r > 0.2),
            baro.sample_sensor_ms,
            baro.range_hpa.filter(|r| *r < PRESSURE_WAVE),
            context.horizontal.filter(|_| !s.sustained),
        ) else {
            scores.clear();
            return false;
        };
        // A route refresh can change the ETA while keeping this departure.
        if scores
            .last()
            .is_some_and(|v| t - v.time > SCORE_GAP || v.eta_seconds != eta_seconds)
        {
            scores.clear();
        }
        scores.push(HandlingScore {
            time: t,
            pressure_time,
            range,
            eta_seconds,
            short_range_settled: pressure.delivered.is_some_and(|r| r <= SETTLED_RANGE),
            short_range: pressure.delivered,
            rotating: context.rotating,
            quiet: field <= FIELD_CUTOFF,
            horizontal,
            stop,
            rest,
        });
        while scores.len() > 1 && t - scores[1].time >= BRAKE_WINDOW {
            scores.remove(0);
        }
        // Require all 12 s of the gradual release to follow that field.
        let prior = context
            .prior_force
            .filter(|_| t - candidate.field_time >= BRAKE_MEMORY / 2.);
        candidate.corroborated(s.frames, prior) && settled(s.frames, t / 1000.)
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Tunnel {
    handling: Option<HandlingStop>,
    peak: f64,
    stable_since: Option<f64>,
    platform: Option<PlatformRest>,
    short: Option<(f64, f64)>,
    stable_stopped: bool,
    variable_since: Option<f64>,
}
impl Tunnel {
    fn clear_candidates(&mut self) {
        self.handling = None;
        self.stable_since = None;
        self.platform = None;
        self.short = None;
    }
    fn platform_rest(&mut self, s: &Step, range: f64, sensor: f64) -> bool {
        let t = s.sample.time_ms;
        let Some(d) = s
            .leg
            .and_then(|l| {
                l.eligible(t)
                    .filter(|d| l.eta_seconds.is_some_and(|eta| t - d >= eta * 1000.))
            })
            .filter(|_| settled(s.frames, t / 1000.))
        else {
            self.platform = None;
            return false;
        };
        if let Some(r) = &mut self.platform
            && r.departure == d
            && t - r.last <= SCORE_GAP
        {
            r.last = t;
            return t - r.since >= REST_WINDOW && sensor - r.pressure_since >= REST_WINDOW;
        }
        self.platform = (range <= STABLE_RANGE).then_some(PlatformRest {
            departure: d,
            since: t,
            pressure_since: sensor,
            last: t,
        });
        false
    }
    fn depart(&mut self, baro: Evidence, t: f64) -> Option<f64> {
        self.peak = 0.;
        self.clear_candidates();
        if baro.status == Stable {
            self.stable_stopped = true;
            self.variable_since = None;
        } else if baro.status == Variable
            && let Some(range) = baro.range_hpa
            && self.stable_stopped
        {
            self.variable_since.get_or_insert(t);
            if range >= DEPARTURE_WAVE {
                self.stable_stopped = false;
                self.peak = range;
                return self.variable_since.take();
            }
        }
        None
    }
    fn stop(
        &mut self,
        s: &Step,
        baro: Evidence,
        pressure: &Pressure,
        context: &TunnelContext,
    ) -> (bool, Option<TunnelStop>) {
        let t = s.sample.time_ms;
        let now = t / 1000.;
        self.stable_stopped = false;
        self.variable_since = None;
        if baro.status == Variable
            && let Some(range) = baro.range_hpa
        {
            self.peak = self.peak.max(range)
        }
        let wave = self.peak >= PRESSURE_WAVE;
        let range = baro.range_hpa.filter(|_| baro.status == Stable);
        if wave && range.is_some_and(|r| r <= STABLE_RANGE) {
            self.stable_since.get_or_insert(t);
        } else {
            self.stable_since = None
        }
        let settled = range.is_some_and(|r| r <= SETTLED_RANGE);
        let stable =
            settled && self.stable_since.is_some_and(|start| t - start >= 5000.) && !context.hold;
        let departure = s
            .leg
            .and_then(|l| l.eligible(t))
            .filter(|_| wave && s.p >= Some(STOP_PROBABILITY) && s.quiet);
        let corroborated =
            departure.is_some() && (settled || pressure.recent.is_some_and(|r| r <= SETTLED_RANGE));
        let previous = self.short;
        if context.due || !context.magnetic {
            self.short = None
        }
        // Flat pressure alone is not evidence of a stop. Look for braking
        // followed by handling and a separate quiet interval after ETA.
        let mut confirmed = false;
        if !wave
            && settled
            && context.quiet_score
            && t - context.run_start >= BRAKE_MEMORY
            && let Some(prior) = context.prior_force
            && let Some(sensor) = baro.sample_sensor_ms
            && let Some(leg) = s.leg
            && let Some(departure) = leg.eligible(t)
            && leg
                .eta_seconds
                .is_some_and(|eta| sensor.min(t - POST_TURN_REST) - departure >= eta * 1000.)
            && low_vibration(s.frames)
        {
            confirmed = projected_release(s.frames, now, ProjectedRelease::AfterTurn(prior));
        }
        let mut evidence = None;
        if (stable || corroborated) && sustained(s.frames, now) == Some(false) {
            if settled {
                if !corroborated && !context.pressure_candidate {
                    evidence = Some(TunnelStop::PressureOnly);
                }
                confirmed = true
            } else if let Some(d) = departure {
                confirmed = previous.is_some_and(|(time, dep)| dep == d && t - time <= SCORE_GAP);
                if !confirmed {
                    self.short = Some((t, d))
                }
            }
        }
        if let Some(range) = range.filter(|_| context.magnetic && wave) {
            if context.due && !confirmed {
                if let Some(sensor) = baro
                    .sample_sensor_ms
                    .filter(|_| s.p >= Some(0.5) && s.quiet)
                {
                    confirmed = self.platform_rest(s, range, sensor);
                } else {
                    self.platform = None
                }
            }
        } else {
            self.platform = None
        }
        confirmed = confirmed
            || (wave
                && s.p.is_some_and(|p| p < 0.5)
                && s.quiet
                && pressure.below_wave()
                && t - context.run_start >= BRAKE_MEMORY
                && s.leg
                    .is_none_or(|l| l.eligible(t).is_some_and(|d| d <= t - BRAKE_MEMORY))
                && rebound(s.frames, now));
        if !confirmed
            && wave
            && context.magnetic
            && let (Some(field), Some(stop)) = (context.field, s.p)
        {
            confirmed = self.handling_stop(s, baro, pressure, context, field, stop);
            if !confirmed
                && ((context.rotating && field > FIELD_CUTOFF && field <= ROTATION_FIELD_CUTOFF)
                    || (s.quiet && stop >= 0.5 && pressure.below_wave()))
                && context.complete_motion
                && t - context.run_start >= BRAKE_MEMORY
                && baro.range_hpa.is_some_and(|range| range < PRESSURE_WAVE)
                && let Some(leg) = s.leg
                // Test eligibility at the start of the three release windows.
                && let Some(departure) = leg.eligible(t - BRAKE_MEMORY / 2.)
                && t - departure >= BRAKE_MEMORY
            {
                // Only corroborate a late reversal with delivered pressure.
                // The early path still needs the full 15-second window.
                let overdue = leg
                    .eta_seconds
                    .is_some_and(|eta| (t - departure) / 1000. >= eta);
                let rebound = if s.quiet {
                    ProjectedRelease::QuietRebound
                } else {
                    ProjectedRelease::TurningRebound
                };
                confirmed = ((!s.quiet && pressure.below_wave())
                    || (overdue && pressure.delivered.is_some_and(|r| r <= SETTLED_RANGE)))
                    && projected_release(s.frames, now, rebound);
                if confirmed && stop >= STOP_PROBABILITY {
                    evidence = Some(TunnelStop::ScoredRebound);
                }
            }
        } else if context.due || !context.magnetic {
            self.handling = None;
        }
        if confirmed {
            self.peak = 0.;
            self.clear_candidates()
        }
        (confirmed, evidence)
    }
}
struct TunnelContext {
    field: Option<f64>,
    quiet_score: bool,
    rotating: bool,
    horizontal: Option<f64>,
    due: bool,
    magnetic: bool,
    pressure_candidate: bool,
    hold: bool,
    run_start: f64,
    complete_motion: bool,
    prior_force: Option<[f64; 2]>,
}

#[derive(Serialize, Deserialize)]
struct FieldScore {
    time: f64,
    veto: Option<bool>,
    active: bool,
    weak_stop: bool,
    vibrating: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Field {
    samples: Vec<(f64, f64)>,
    scores: Vec<FieldScore>,
    quiet_score_ms: Option<f64>,
}
impl Field {
    // See observeQuietScore. The midpoint is only used after two stop
    // votes, independently of the ordinary magnetic veto.
    fn observe_quiet_score(&mut self, t: f64, p: Option<f64>, field: Option<f64>) {
        let (Some(p), Some(field)) = (p, field.filter(|v| *v <= ROTATION_FIELD_CUTOFF)) else {
            self.quiet_score_ms = None;
            return;
        };
        let previous = self.scores.last().filter(|s| t - s.time <= SCORE_GAP);
        if previous.is_none() {
            self.quiet_score_ms = None;
        }
        if p < 0.5 {
            return;
        }
        if field <= FIELD_CUTOFF {
            self.quiet_score_ms = Some(t);
        } else if let Some(prev) = previous.filter(|s| s.veto == Some(true) && !s.weak_stop) {
            let mid = (prev.time + t) / 2.;
            if self.deviation(mid).is_some_and(|v| v <= FIELD_CUTOFF) {
                self.quiet_score_ms = Some(mid);
            }
        }
    }

    fn deviation(&self, t: f64) -> Option<f64> {
        let rows = &self.samples[self.samples.partition_point(|(time, _)| *time < t - 2000.)
            ..self.samples.partition_point(|(time, _)| *time <= t)];
        if rows.len() < 4
            || t - rows.last()?.0 > 500.
            || rows[0].0 - (t - 2000.) > 500.
            || rows.windows(2).any(|w| w[1].0 - w[0].0 > 500.)
        {
            return None;
        }
        Some(sd(&rows.iter().map(|r| r.1).collect::<Vec<_>>()))
    }
    fn hold(&self, step: &Step, handling: Option<&HandlingStop>) -> bool {
        let t = step.sample.time_ms;
        let [.., previous, last] = self.scores.as_slice() else {
            return false;
        };
        if t - last.time > 600.
            || t - self.scores[0].time < 10000. - 600.
            || self.scores.iter().any(|s| s.veto.is_none())
            || self.scores.windows(2).any(|w| w[1].time - w[0].time > 600.)
        {
            return false;
        }
        if self.scores.iter().all(|s| s.veto == Some(true)) {
            return last.weak_stop;
        }
        // As in shouldHoldPressureStop, bridge brief quiet spells with only
        // weak stop votes. Leave recent rotation to the handling check.
        if let Some(leg) = step.leg
            && let Some(departure) = leg.eligible(t)
            && let Some(eta) = leg.eta_seconds
            && self.scores[0].time >= departure
            && self.scores.iter().any(|s| !s.active)
        {
            let recent = t - 2000.;
            let mut vetoes = 0;
            let mut recent_veto = false;
            for score in &self.scores {
                if score.veto == Some(true) {
                    vetoes += 1;
                    recent_veto |= score.time >= recent;
                } else if !score.weak_stop || (score.active && score.time >= recent) {
                    recent_veto = false;
                    break;
                }
            }
            if recent_veto
                && vetoes > self.scores.len() / 2
                && ((t - departure) / 1000. < eta
                    || (vetoes == self.scores.len() - 1 && last.weak_stop))
            {
                return true;
            }
        }
        // A turn or an isolated quiet reading can interrupt the veto.
        // Only bridge it before ETA on the leg that saw the strong field.
        let (Some(candidate), Some(leg)) = (handling, step.leg) else {
            return false;
        };
        t - candidate.field_time <= BRAKE_MEMORY
            && leg.eligible(t) == Some(candidate.departure)
            && leg
                .eta_seconds
                .is_some_and(|eta| (t - candidate.departure) / 1000. < eta)
            && last.vibrating
            && previous.vibrating
            && self.scores.windows(2).all(|w| w[0].active || w[1].active)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Trial {
    frames: Vec<Frame>,
    #[serde(default, deserialize_with = "optional_mid_leg")]
    mid_leg: mid_leg::MidLeg,
    held_shake: Option<(f64, f64)>,
    field: Field,
    handling_start: Option<f64>,
    earlier_force: Option<EarlierForce>,
    previous: Option<Sample>,
    next_score: f64,
    baseline: Confirmed,
    magnetic: Confirmed,
    guarded: Guided,
    assisted: Option<Guided>,
    committed: Option<Guided>,
    series: Option<u64>,
    tunnel: Tunnel,
}
fn optional_mid_leg<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<mid_leg::MidLeg, D::Error> {
    Ok(Option::<mid_leg::MidLeg>::deserialize(input)?.unwrap_or_default())
}

impl Trial {
    pub fn new() -> Self {
        Self {
            baseline: Confirmed::new(),
            magnetic: Confirmed::new(),
            ..Default::default()
        }
    }
    fn live(&self) -> &Guided {
        self.assisted
            .as_ref()
            .or(self.committed.as_ref())
            .unwrap_or(&self.guarded)
    }
    pub fn moving(&mut self, t: f64) -> bool {
        if self.previous.is_none() && self.guarded.base.phase == Waiting {
            self.guarded.base.phase = Running;
            self.guarded.base.since = t
        } else if self.last() == Some(t) && self.live().phase == Stop {
            self.earlier_force = None;
            self.guarded.run(t, t);
            for other in [&mut self.committed, &mut self.assisted]
                .into_iter()
                .flatten()
            {
                other.run(t, t)
            }
            self.tunnel = Tunnel::default();
        } else {
            return false;
        }
        true
    }
    pub fn stop(&mut self, t: f64) {
        self.earlier_force = None;
        self.guarded.stop(t);
        for other in [&mut self.committed, &mut self.assisted]
            .into_iter()
            .flatten()
        {
            other.stop(t)
        }
        self.tunnel = Tunnel::default();
    }
    pub fn applied(&mut self, comparison: Option<Comparison>) {
        if let Some(Comparison {
            observed_ms: observed,
            accepted_ms: accepted,
        }) = comparison
        {
            if observed < accepted && self.guarded.phase == Stop {
                self.assisted = None;
                self.committed = None;
                self.tunnel = Tunnel::default();
                return;
            }
            self.stop(accepted);
            if observed < accepted {
                self.guarded.held(observed);
                if let Some(live) = self.assisted.as_mut().or(self.committed.as_mut()) {
                    live.held(observed)
                }
            }
        }
        if self.assisted.as_ref().is_some_and(|a| a.phase == Stop) {
            self.committed = self.assisted.take()
        }
    }
    pub(super) fn running(&self) -> bool {
        self.live().phase == Running
    }
    pub fn calibrating(&self) -> bool {
        self.live().calibrating()
    }
    pub fn status(&self) -> (Phase, Option<f64>) {
        (self.guarded.phase, self.guarded.base.above_ms)
    }
    pub fn last(&self) -> Option<f64> {
        self.previous.map(|s| s.time_ms)
    }
    pub fn lookback(&self) -> f64 {
        (DEPARTURE_SECONDS * 1000. + GAP_MS)
            .max(VIBRATION_MS + SCORE_GAP)
            .max(
                self.last()
                    .zip(self.tunnel.variable_since)
                    .map_or(0., |(t, v)| t - v + GAP_MS),
            )
    }
    pub fn field(&mut self, t: f64, magnitude: f64) -> bool {
        let samples = &mut self.field.samples;
        if samples.last().is_some_and(|last| t <= last.0) {
            return false;
        }
        samples.push((t, magnitude));
        samples.drain(..samples.partition_point(|s| s.0 < t - 3000.));
        true
    }
    pub fn incomplete_motion(&mut self, time: Option<f64>) {
        if self
            .last()
            .is_some_and(|last| time.is_none_or(|t| t > last))
        {
            self.mid_leg
                .note_partial(time, self.handling_start.is_some());
            self.field.quiet_score_ms = None;
            self.handling_start = None;
            self.earlier_force = None;
            self.held_shake = None;
            self.tunnel.handling = None;
        }
    }
    fn clear_window(&mut self) {
        self.handling_start = None;
        self.earlier_force = None;
        self.frames.clear();
        self.held_shake = None;
        self.field.scores.clear();
        self.field.quiet_score_ms = None;
        self.tunnel.clear_candidates();
    }

    pub fn step(
        &mut self,
        sample: Sample,
        magnetic: bool,
        leg: Option<Leg>,
        pressure: Option<Pressure>,
    ) -> Option<Observation> {
        let t = sample.time_ms;
        if self.last().is_some_and(|prev| t <= prev) {
            return None;
        }
        let gap = self.last().map_or(f64::INFINITY, |prev| t - prev);
        // Keep the training clock in seconds for all feature-window boundaries.
        let now = t / 1000.;
        if gap > GAP_MS {
            self.clear_window();
            self.next_score = now + 24.
        }
        let Some((frame, up)) = Frame::new(
            &sample,
            self.previous.as_ref().filter(|_| !self.frames.is_empty()),
        ) else {
            self.clear_window();
            self.previous = None;
            return None;
        };
        let start = *self.handling_start.get_or_insert(t);
        self.frames.push(frame);
        self.previous = Some(sample);
        let departure = leg.and_then(|l| l.departure_ms).filter(|_| {
            magnetic
                && pressure.as_ref().is_some_and(|p| p.series.is_some())
                && self.running()
                && t - start >= BRAKE_MEMORY
        });
        if self.earlier_force.as_ref().map(|p| p.departure) != departure {
            self.earlier_force = None;
        }
        let run_start = self.live().start();
        let expired = self.frames.partition_point(|f| f.seconds < now - 24.);
        for f in self.frames.drain(..expired) {
            if let Some(d) = departure
                && f.seconds >= start / 1000.
            {
                self.earlier_force =
                    EarlierForce::observe(self.earlier_force.take(), &f, d, run_start);
            }
        }
        let due = now >= self.next_score;
        let mut p = None;
        let mut stable = true;
        let mut strong = false;
        let mut deviation = None;
        let mut handling_field = None;
        let mut force = None;

        if due {
            self.next_score = now + 0.45;
            p = probability(&self.frames, now);
            let recent = since(&self.frames, now - 2.);
            stable = stable_rotation(recent);
            if (self.tunnel.handling.is_some()
                || ((self.assisted.is_some() || leg.is_some()) && !stable))
                && recent.len() >= 8
            {
                let shaking = recent.iter().map(|f| f.signals[0].powi(2)).sum::<f64>()
                    > recent.len() as f64 * MAX_ACCEL.powi(2);
                strong = !stable && shaking;
                if !shaking {
                    force = Some(horizontal(recent).norm());
                }
            }
            deviation = self.field.deviation(t);
            // Only the handling path excludes field samples before the interruption.
            handling_field = deviation.filter(|_| {
                let rows = &self.field.samples;
                rows[rows.partition_point(|r| r.0 < t - 2000.)].0 >= start
            });
            self.field.observe_quiet_score(
                t,
                p,
                handling_field.filter(|_| departure.is_some() && stable),
            );
        }
        let veto = stable && deviation > Some(FIELD_CUTOFF);
        let quiet = magnetic && stable && deviation.is_some_and(|v| v <= FIELD_CUTOFF);
        let field_veto = (magnetic && deviation.is_some()).then_some(veto);
        let suppressed =
            magnetic && deviation > Some(ROTATION_FIELD_CUTOFF) && field_veto == Some(false);
        let baseline = self.baseline.phase;
        let reference = self.magnetic.phase;
        let previous = self.live().phase;
        let resumed = self.assisted.is_some() && pressure.is_none();
        if resumed {
            self.assisted = None
        }
        let guarded = self.guarded.phase;
        let compare = pressure.is_some();
        let pressure = pressure.unwrap_or_default();
        if self.series != pressure.series {
            self.tunnel = Tunnel::default();
            self.series = pressure.series
        }
        let tunnel_running = pressure.variable()
            && pressure
                .evidence
                .and_then(|e| e.range_hpa)
                .is_some_and(|r| r >= DEPARTURE_WAVE || self.tunnel.peak >= PRESSURE_WAVE);
        let assisted_suppressed = suppressed
            || (strong && pressure.variable())
            || (p.is_some() && tunnel_running && !stable);
        let sustained = p.is_some() && sustained(&self.frames, now) == Some(true);
        let rest = p.and_then(|_| {
            if low_vibration(&self.frames) {
                Some(1.)
            } else {
                release_probability(&self.frames)
            }
        });
        let mut step = Step {
            sample: &sample,
            frames: &self.frames,
            gap,
            up,
            p,
            rest,
            veto: field_veto,
            quiet,
            magnetic_active: magnetic && deviation > Some(FIELD_CUTOFF),
            sustained,
            suppressed,
            mid_leg: mid_leg::Evidence::default(),
            leg,
            check_dwell: false,
            check_brake: leg.is_some()
                && p >= Some(STOP_PROBABILITY)
                && field_veto.is_none()
                && stable
                && rest.is_some_and(|r| r < 0.5),
        };
        let base = Step {
            veto: Some(false),
            quiet: false,
            sustained: false,
            check_brake: false,
            ..step
        };
        // Between normal score ticks, check the field only for an actual reversal.
        let mut mid_leg = self
            .mid_leg
            .observe(&step, previous, due, strong, t - start, || {
                tunnel_running || (magnetic && self.field.deviation(t) > Some(FIELD_CUTOFF))
            });
        // Strong handling can look like a stop with no field samples.
        // Ordinary legs still require the original 60% arrival window.
        let eligible = leg
            .filter(|l| {
                l.mid_leg_start_ms.is_none()
                    && previous == Running
                    && field_veto.is_none()
                    && !tunnel_running
                    && p.is_some()
            })
            .and_then(|l| l.eligible(t));
        mid_leg.hold |= strong && eligible.is_some();
        step.mid_leg = mid_leg;
        step.suppressed |= mid_leg.hold;
        self.baseline.step(&base, None);
        self.magnetic.step(
            &Step {
                veto: Some(veto),
                ..base
            },
            None,
        );
        let (guarded_magnetic_veto, brake_release_confirmed) = self.guarded.step(&step);
        let check_dwell = magnetic && deviation.is_some() && pressure.below_wave();
        if let Some(c) = &mut self.committed {
            c.step(&Step {
                check_dwell,
                ..step
            });
        }
        if let Some(a) = &mut self.assisted {
            a.step(&Step {
                check_dwell,
                suppressed: assisted_suppressed || mid_leg.hold,
                ..step
            });
        }
        let scored_stop = mid_leg.corroborated && self.live().phase == Stop;
        // Only retain a score that would have passed the normal streak
        // check. Require an independent brake release in the same run.
        let mut release = mid_leg.rebound;
        if let Some(score) = p {
            self.held_shake = self
                .held_shake
                .filter(|&(d, at)| Some(d) == eligible && t - at <= BRAKE_MEMORY);
            if let Some(d) = eligible
                && strong
                && self.live().sustained_stop(t)
            {
                self.held_shake = Some((d, t));
            } else if self.held_shake.is_some()
                && !strong
                && t - start >= BRAKE_MEMORY
                && mid_leg_brake(
                    &self.frames,
                    now,
                    Some(score),
                    false,
                    false,
                    BRAKE_MEMORY / 1000.,
                ) == MidLegBrake::Rebound
            {
                release = true;
                self.held_shake = None;
            }
        }
        let confirmed_release = release && !tunnel_running;
        if release && (self.assisted.is_none() || confirmed_release) {
            self.assisted
                .as_mut()
                .or(self.committed.as_mut())
                .unwrap_or(&mut self.guarded)
                .stop(t);
        }
        if self.assisted.is_none()
            && previous == Running
            && self.live().phase == Stop
            && p.is_some()
            && tunnel_running
            && (!stable || mid_leg.rebound)
        {
            self.assisted.get_or_insert_default().run(t, run_start);
        }
        let candidate = p.is_some() && self.live().pressure_eligible(&step);
        let mut confirmed = candidate && pressure.evidence.is_some_and(|e| e.status == Stable);
        let mut tunnel_stop = None;
        let mut departure = None;
        let running = self.live().phase == Running;
        match pressure.evidence {
            Some(e) if matches!(e.status, Stable | Variable) => {
                if running {
                    let context = TunnelContext {
                        field: handling_field,
                        quiet_score: magnetic
                            && p.is_some()
                            && self
                                .field
                                .quiet_score_ms
                                .is_some_and(|ms| t - ms <= POST_TURN_REST),
                        rotating: !stable,
                        horizontal: force,
                        due,
                        magnetic,
                        pressure_candidate: candidate,
                        hold: magnetic && self.field.hold(&step, self.tunnel.handling.as_ref()),
                        run_start: self.live().start(),
                        complete_motion: t - start >= BRAKE_MEMORY,
                        prior_force: self
                            .earlier_force
                            .as_ref()
                            .filter(|p| !p.braking && self.frames[0].seconds - p.last <= 0.25)
                            .and_then(|p| p.drive),
                    };
                    let (stopped, evidence) = self.tunnel.stop(&step, e, &pressure, &context);
                    tunnel_stop = evidence;
                    confirmed |= stopped;
                } else {
                    departure = self.tunnel.depart(e, t)
                }
            }
            other => {
                let peak = if running && other.is_some_and(|e| e.status == Stale) {
                    self.tunnel.peak
                } else {
                    0.
                };
                self.tunnel = Tunnel {
                    peak,
                    ..Default::default()
                };
            }
        }
        if confirmed {
            self.tunnel.handling = None;
            self.assisted.get_or_insert_default().stop(t)
        } else if let Some(start) = departure {
            self.assisted.get_or_insert_default().run(t, start)
        }
        // Only preceding completed magnetic votes can veto the current pressure stop.
        if due {
            let scores = &mut self.field.scores;
            scores.push(FieldScore {
                time: t,
                veto: field_veto,
                active: step.magnetic_active,
                weak_stop: p.is_some_and(|p| p < 0.5),
                vibrating: step.magnetic_active
                    && p.is_some_and(|p| p < STOP_PROBABILITY)
                    && rest.is_some_and(|r| r < 0.5),
            });
            scores.drain(..scores.partition_point(|s| s.time < t - 10000.));
        }
        let effective = self.live().phase;
        let phase = self.guarded.phase;
        let changed = compare && (previous != effective || guarded != phase);
        if p.is_none()
            && !resumed
            && previous == effective
            && baseline == self.baseline.phase
            && reference == self.magnetic.phase
            && guarded == phase
        {
            return None;
        }
        let departed = previous != Running && effective == Running;
        let acceleration = self.live().acceleration_at(t).filter(|_| departed);
        Some(Observation {
            time_ms: t,
            acceleration_start_ms: acceleration,
            vibration_start_ms: self
                .live()
                .vibration_at(t)
                .filter(|_| departed && acceleration.is_none()),
            baseline: self.baseline.phase,
            magnetic: self.magnetic.phase,
            guarded_restart: phase,
            guarded_restart_start_ms: if guarded == Stop
                && phase == Running
                && previous == Running
                && effective == Running
            {
                self.guarded
                    .acceleration_at(t)
                    .or_else(|| self.guarded.vibration_at(t))
            } else {
                None
            },
            assisted_phase: (compare || self.committed.is_some()).then_some(effective),
            resumed_unassisted: resumed,
            comparison_changed: changed,
            pressure_assist_enabled: changed,
            barometer: pressure.evidence.filter(|_| changed),
            recovery_stop_candidate: guarded == Running
                && phase == Stop
                && effective == Running
                && p >= Some(STOP_PROBABILITY)
                && field_veto == Some(false)
                && !suppressed
                && !sustained
                && pressure.variable()
                && pressure.delivered.is_some_and(|r| r <= SETTLED_RANGE),
            pressure_release_confirmed: confirmed,
            tunnel_stop,
            stop_probability: p,
            magnetic_sd: deviation,
            veto_evidence: veto,
            brake_release_confirmed: brake_release_confirmed || confirmed_release,
            mid_leg_stop_confirmed: !tunnel_running
                && (mid_leg.rebound || scored_stop)
                && leg.is_some_and(|l| l.eligible(t).is_none()),
            guarded_magnetic_veto,
        })
    }
}
