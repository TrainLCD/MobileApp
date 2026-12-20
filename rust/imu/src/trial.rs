use super::{detector::*, features::*, *};
use Phase::*;

const FIELD_CUTOFF: f64 = 1.4281582368892662;
const PRESSURE_WAVE: f64 = 0.65;
const STABLE_RANGE: f64 = 0.08;
const SETTLED_RANGE: f64 = 0.06;
const DEPARTURE_WAVE: f64 = 0.3;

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
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pressure {
    series: Option<u64>,
    evidence: Option<Evidence>,
    recent: Option<f64>,
    delivered: Option<f64>,
}
impl Pressure {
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
pub(super) struct Observation {
    time_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    acceleration_start_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vibration_start_ms: Option<f64>,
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    brake_release_confirmed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    recovery_stop_candidate: bool,
}

struct PlatformRest {
    departure: f64,
    since: f64,
    pressure_since: f64,
    last: f64,
}
#[derive(Default)]
struct Tunnel {
    peak: f64,
    stable_since: Option<f64>,
    platform: Option<PlatformRest>,
    short: Option<(f64, f64)>,
    stable_stopped: bool,
    variable_since: Option<f64>,
}
impl Tunnel {
    fn clear_candidates(&mut self) {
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
    ) -> bool {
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
        let mut confirmed = false;
        if (stable || corroborated) && sustained(s.frames, now) == Some(false) {
            if settled {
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
        if confirmed {
            self.peak = 0.;
            self.clear_candidates()
        }
        confirmed
    }
}
struct TunnelContext {
    due: bool,
    magnetic: bool,
    hold: bool,
    run_start: f64,
}

#[derive(Default)]
struct Field {
    samples: Vec<(f64, f64)>,
    scores: Vec<(f64, bool)>,
    last_probability: Option<f64>,
}
impl Field {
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
    fn hold(&self, t: f64) -> bool {
        self.scores.last().is_some_and(|s| t - s.0 <= 600.)
            && t - self.scores[0].0 >= 10000. - 600.
            && self.last_probability.is_some_and(|p| p < 0.5)
            && self.scores.iter().all(|s| s.1)
            && self.scores.windows(2).all(|w| w[1].0 - w[0].0 <= 600.)
    }
}

#[derive(Default)]
pub(super) struct Trial {
    frames: Vec<Frame>,
    field: Field,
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
    pub fn moving(&mut self, t: f64) {
        if self.previous.is_none() && self.guarded.base.phase == Waiting {
            self.guarded.base.phase = Running;
            self.guarded.base.since = t
        }
    }
    pub fn stop(&mut self, t: f64) {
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
    fn clear_window(&mut self) {
        self.frames.clear();
        self.field.scores.clear();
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
        self.frames.push(frame);
        self.previous = Some(sample);
        self.frames
            .drain(..self.frames.partition_point(|f| f.seconds < now - 24.));
        let due = now >= self.next_score;
        let mut p = None;
        let mut stable = true;
        let mut strong = false;
        let mut deviation = None;
        if due {
            self.next_score = now + 0.45;
            p = probability(&self.frames, now);
            let recent = since(&self.frames, now - 2.);
            stable = stable_rotation(recent);
            strong = self.assisted.is_some()
                && !stable
                && recent.len() >= 8
                && recent.iter().map(|f| f.signals[0].powi(2)).sum::<f64>()
                    > recent.len() as f64 * MAX_ACCEL.powi(2);
            deviation = self.field.deviation(t);
        }
        let veto = stable && deviation > Some(FIELD_CUTOFF);
        let quiet = magnetic && stable && deviation.is_some_and(|v| v <= FIELD_CUTOFF);
        let field_veto = (magnetic && deviation.is_some()).then_some(veto);
        let suppressed = magnetic && deviation > Some(20.) && field_veto == Some(false);
        let baseline = self.baseline.phase;
        let reference = self.magnetic.phase;
        let previous = self.live().phase;
        let run_start = self.live().start();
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
        let step = Step {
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
                suppressed: assisted_suppressed,
                ..step
            });
        }
        if self.assisted.is_none()
            && previous == Running
            && self.live().phase == Stop
            && p.is_some()
            && tunnel_running
            && !stable
        {
            self.assisted.get_or_insert_default().run(t, run_start);
        }
        let candidate = p.is_some() && self.live().pressure_eligible(&step);
        let mut confirmed = candidate && pressure.evidence.is_some_and(|e| e.status == Stable);
        let mut departure = None;
        let running = self.live().phase == Running;
        match pressure.evidence {
            Some(e) if matches!(e.status, Stable | Variable) => {
                if running {
                    let context = TunnelContext {
                        due,
                        magnetic,
                        hold: magnetic && self.field.hold(t),
                        run_start: self.live().start(),
                    };
                    confirmed |= self.tunnel.stop(&step, e, &pressure, &context);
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
            self.assisted.get_or_insert_default().stop(t)
        } else if let Some(start) = departure {
            self.assisted.get_or_insert_default().run(t, start)
        }
        // Only preceding completed magnetic votes can veto the current pressure stop.
        if due {
            let scores = &mut self.field.scores;
            scores.push((t, field_veto == Some(true)));
            scores.drain(..scores.partition_point(|s| s.0 < t - 10000.));
            self.field.last_probability = p;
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
            stop_probability: p,
            magnetic_sd: deviation,
            veto_evidence: veto,
            brake_release_confirmed,
            guarded_magnetic_veto,
        })
    }
}
