use super::{brake::Brake, features::*, *};

#[derive(Default, Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Phase {
    #[default]
    Waiting,
    Running,
    Stop,
}
use Phase::*;

#[derive(Clone, Copy)]
pub(super) struct Step<'a> {
    pub sample: &'a Sample,
    pub frames: &'a [Frame],
    pub gap: f64,
    pub up: Vector,
    pub p: Option<f64>,
    pub mid_leg: mid_leg::Evidence,
    pub rest: Option<f64>,
    pub veto: Option<bool>,
    pub quiet: bool,
    pub magnetic_active: bool,
    pub sustained: bool,
    pub suppressed: bool,
    pub check_brake: bool,
    pub leg: Option<Leg>,
    pub check_dwell: bool,
}

impl Step<'_> {
    // Look back one calibration interval beyond the two-second restart
    // guard for a weak force that was already present before the stop.
    fn residual_acceleration(&self, index: usize, axis: Vector) -> bool {
        let launch = &self.frames[index + 1..];
        if launch.len() < 4 || launch.iter().any(|f| f.horizontal.dot(axis) >= SUSTAINED) {
            return false;
        }
        let end = self.frames[index].seconds;
        let mut prior = 0.;
        for i in 0..3 {
            let rows = interval(
                self.frames,
                end - f64::from(i) * DEPARTURE_SECONDS,
                DEPARTURE_SECONDS,
            );
            if rows.len() < 4 || rows.iter().any(|f| f.horizontal.dot(axis) <= 0.) {
                return false;
            }
            prior = horizontal(rows).dot(axis);
            if prior < DEPARTURE_ACCEL {
                return false;
            }
        }
        // Equal accelerations can round differently across unequal sample counts.
        const TOLERANCE_MPS2: f64 = 1e-9;
        prior > horizontal(launch).dot(axis) + TOLERANCE_MPS2
    }

    // Dips can restart calibration in the tail of a turn. Match delayedTurn
    // in the reference, including the minimum sample count in each half.
    fn delayed_turn(&self, start: usize, axis: Vector) -> bool {
        let launch = &self.frames[start + 1..];
        if launch.len() < 4 || launch.iter().any(|f| f.horizontal.dot(axis) >= SUSTAINED) {
            return false;
        }
        let end = self.frames[start].seconds;
        let Some(index) = self.frames[..start]
            .iter()
            .rposition(|f| f.signals[2] > MAX_ROTATION)
        else {
            return false;
        };
        let turn = &self.frames[index];
        let impulse = turn.horizontal.dot(axis);
        if !(DEPARTURE_SECONDS..=2. * DEPARTURE_SECONDS).contains(&(end - turn.seconds))
            || impulse < SUSTAINED
        {
            return false;
        }
        let tail = &self.frames[index + 1..=start];
        if tail.iter().any(|f| f.horizontal.dot(axis) <= 0.) {
            return false;
        }
        let middle = (turn.seconds + end) / 2.;
        let (early, late) = tail.split_at(tail.partition_point(|f| f.seconds <= middle));
        if early.len() < 2 || late.len() < 2 {
            return false;
        }
        let first = horizontal(early).dot(axis);
        let second = horizontal(late).dot(axis);
        impulse > first && first > second && second > horizontal(launch).dot(axis)
    }

    // Only the delayed turn check also applies to a first departure.
    fn reject_departure(&self, start_ms: f64, axis: Vector, restart: bool) -> bool {
        // Match the backdated calibration start, which can be more than
        // a second ago, to the nearest observed frame.
        let start = start_ms / 1000.;
        let index = self
            .frames
            .windows(2)
            .rposition(|pair| (pair[0].seconds + pair[1].seconds) / 2. <= start)
            .map_or(0, |i| i + 1);
        let Some(turn) = self.frames.get(index) else {
            return false;
        };
        if restart && self.residual_acceleration(index, axis) {
            return true;
        }
        if turn.signals[2] <= MAX_ROTATION {
            return self.delayed_turn(index, axis);
        }
        if !restart {
            return false;
        }
        let rows = &self.frames[index + 1..];
        let middle = (turn.seconds + self.sample.time_ms / 1000.) / 2.;
        let (early, late) = rows.split_at(rows.partition_point(|f| f.seconds <= middle));
        if early.len() < 2 || late.len() < 2 {
            return false;
        }
        let first = horizontal(early).dot(axis);
        turn.horizontal.dot(axis) > first
            && first >= SUSTAINED
            && first > horizontal(late).dot(axis)
            && late[late.len() - 1].horizontal.dot(axis) < SUSTAINED
    }

    fn primary(&self) -> bool {
        self.p >= Some(STOP_PROBABILITY) || self.mid_leg.deferred
    }
    fn ready(&self, score: &mut Streak, settled: bool) -> f64 {
        let t = self.sample.time_ms;
        let handled = (self.mid_leg.after_handling || self.mid_leg.fading)
            && score
                .high
                .is_some_and(|at| t - at >= VIBRATION_STOP_EVIDENCE_MS);
        score.duration(t, settled || handled)
    }
    fn score_window(&self) -> f64 {
        if self.mid_leg.longer {
            VIBRATION_STOP_EVIDENCE_MS
        } else {
            1000.
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Streak {
    high: Option<f64>,
    above: Option<f64>,
}
impl Streak {
    fn duration(&mut self, t: f64, field_settled: bool) -> f64 {
        if field_settled && self.high.is_some_and(|h| t - h >= 1000.) {
            self.above = self.high
        }
        t - *self.above.get_or_insert(t)
    }
    fn sustained(&self, t: f64) -> bool {
        self.high.is_some_and(|h| t - h >= 1000.)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Confirmed {
    pub phase: Phase,
    detector: Estimator,
    calibration: Option<Vector>,
    brake: Option<Brake>,
    pub since: f64,
    pub above_ms: Option<f64>,
    score: Streak,
    previous_veto: bool,
    last_score: Option<f64>,
    stopped: Option<f64>,
    from_vibration: bool,
    quiet: Option<f64>,
}
impl Confirmed {
    pub fn new() -> Self {
        Self {
            detector: Estimator::departure(),
            ..Default::default()
        }
    }
    fn reset_detector(&mut self) {
        self.detector = Estimator::departure();
        self.calibration = None
    }
    fn reset(&mut self, phase: Phase, stopped: Option<f64>) {
        self.phase = phase;
        self.stopped = stopped;
        self.from_vibration = false;
        self.reset_detector();
        self.brake = None;
        self.score = Streak::default();
        self.previous_veto = false;
        self.quiet = None;
    }
    fn can_depart(&mut self, s: &Step) -> bool {
        let Some(stop) = self.stopped else {
            return true;
        };
        let t = s.sample.time_ms;
        if t - stop < 2000. {
            if s.gap > GAP_MS {
                self.quiet = None
            }
            if s.sample
                .horizontal()
                .is_none_or(|h| h.norm() >= DEPARTURE_ACCEL)
                || s.sample
                    .rotation_deg_per_second
                    .is_none_or(|r| r > MAX_ROTATION)
            {
                self.quiet = None;
                return false;
            }
            if t - *self.quiet.get_or_insert(t) < DEPARTURE_SECONDS * 1000. {
                return false;
            }
        }
        self.stopped = None;
        self.quiet = None;
        true
    }
    fn depart(&mut self, s: &Step, guard: bool) {
        if guard {
            let norm = s.sample.horizontal().map_or(0., Vector::norm);
            if s.sample
                .rotation_deg_per_second
                .is_none_or(|r| r > MAX_ROTATION)
                || !(DEPARTURE_ACCEL..=MAX_ACCEL).contains(&norm)
            {
                self.calibration = None;
            } else if let Some(up) = self.calibration {
                if s.up.dot(up) < 10_f64.to_radians().cos() {
                    self.reset_detector();
                    self.calibration = Some(s.up);
                }
            } else {
                self.calibration = Some(s.up)
            }
        }
        self.detector.step(s.sample, None);
        match self.detector.phase {
            estimate::Phase::Invalid => self.reset_detector(),
            estimate::Phase::Accelerating => {
                if guard
                    && self
                        .detector
                        .start
                        .zip(self.detector.axis)
                        .is_some_and(|(start, axis)| {
                            s.reject_departure(start, axis, self.phase == Stop)
                        })
                {
                    // Re-arm the ordinary guard before checking the same tail again.
                    self.reset_detector();
                    self.stopped = Some(s.sample.time_ms);
                    return;
                }
                self.brake = self
                    .detector
                    .axis
                    .filter(|_| guard)
                    .map(|axis| Brake::new(axis, s.up));
                self.calibration = None;
                self.since = s.sample.time_ms;
                self.phase = Running;
            }
            _ => {}
        }
    }
    // Reference arms receive only their own veto, without assisted restart guards.
    pub fn step(&mut self, s: &Step, guidance: Option<Phase>) -> Option<bool> {
        let t = s.sample.time_ms;
        let guard = guidance.is_some();
        if s.gap > GAP_MS {
            self.brake = None;
            self.calibration = None
        }
        if self.phase != Running && guidance != Some(Running) && self.can_depart(s) {
            self.depart(s, guard)
        } else {
            self.calibration = None
        }
        self.above_ms = None;
        s.p?;
        let continuous = self.last_score.is_some_and(|last| t - last <= SCORE_GAP);
        let field_settled = continuous && self.previous_veto && s.quiet;
        self.previous_veto = s.veto == Some(true) || (guard && s.suppressed);
        self.last_score = Some(t);
        if !continuous {
            self.score = Streak::default()
        }
        if self.phase != Running || !s.primary() || s.sustained {
            self.score = Streak::default();
            return None;
        }
        self.score.high.get_or_insert(t);
        if s.veto == Some(true) && (self.from_vibration || self.since <= t - 2000.) {
            self.score.above = None;
            return Some(true);
        }
        if guard && s.suppressed {
            self.score.above = None;
            return s.veto.map(|_| false);
        }
        let duration = s.ready(&mut self.score, field_settled);
        self.above_ms = Some(duration);
        if duration >= s.score_window() {
            // Without a reliable departure axis the apparent brake can
            // itself be a release. A brief score must still be deferred.
            if s.check_brake
                && !(s.mid_leg.fading && duration >= VIBRATION_STOP_EVIDENCE_MS)
                && self.brake.as_mut().is_some_and(|b| b.defer(s))
            {
                return None;
            }
            self.reset(Stop, guard.then_some(t));
        }
        s.veto.map(|_| false)
    }
    fn confirm_release(&mut self, s: &Step) -> bool {
        let Some(p) = s.p else { return false };
        let t = s.sample.time_ms;
        let overdue = s.leg.is_some_and(|l| {
            l.distance_m.is_none()
                && l.eta_seconds
                    .is_some_and(|eta| eta > 0. && t - self.since > eta * 1000. * 1.4)
        });
        if self.phase == Running
            && self
                .brake
                .as_mut()
                .is_some_and(|b| b.confirms(s, p, overdue))
            && !s.mid_leg.hold
        {
            self.reset(Stop, Some(t));
            true
        } else {
            false
        }
    }
}

const VIBRATION_STOP_EVIDENCE_MS: f64 = 2000.;

#[derive(Default, Serialize, Deserialize)]
struct Evidence {
    vibrating: Option<f64>,
    stable_at: Option<f64>,
    rest: Option<f64>,
    magnetic_run: Option<f64>,
    peak: Option<f64>,
    score: Streak,
    previous_veto: bool,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Guided {
    pub base: Confirmed,
    pub phase: Phase,
    previous: Phase,
    vibration_start: Option<f64>,
    vibration_at: Option<f64>,
    last: Option<f64>,
    observed: bool,
    e: Evidence,
}
impl Default for Guided {
    fn default() -> Self {
        Self {
            base: Confirmed::new(),
            phase: Waiting,
            previous: Waiting,
            vibration_start: None,
            vibration_at: None,
            last: None,
            observed: false,
            e: Evidence::default(),
        }
    }
}
impl Guided {
    fn clear(&mut self) {
        self.e = Evidence::default();
        self.observed = false;
        self.vibration_start = None;
        self.vibration_at = None;
    }
    pub fn stop(&mut self, t: f64) {
        self.base.reset(Stop, Some(t));
        self.previous = Stop;
        self.phase = Stop;
        self.clear();
    }
    pub fn run(&mut self, t: f64, start: f64) {
        self.base.reset(Running, None);
        self.base.since = start;
        self.previous = Running;
        self.phase = Running;
        self.clear();
        self.vibration_at = Some(t);
        self.vibration_start = Some(start);
    }
    pub fn held(&mut self, t: f64) {
        if self.base.stopped.is_some_and(|stop| t < stop) {
            self.base.stopped = Some(t)
        }
    }
    pub fn start(&self) -> f64 {
        if self.base.phase == Running {
            self.base.since
        } else {
            self.vibration_start.unwrap_or(self.base.since)
        }
    }
    pub fn calibrating(&self) -> bool {
        self.base.detector.calibrating()
    }
    pub fn acceleration_at(&self, t: f64) -> Option<f64> {
        self.base.detector.start.filter(|_| self.base.since == t)
    }
    pub fn vibration_at(&self, t: f64) -> Option<f64> {
        self.vibration_start
            .filter(|_| self.vibration_at == Some(t))
    }
    pub fn sustained_stop(&self, t: f64) -> bool {
        self.phase == Running
            && ((self.base.phase == Running && self.base.score.sustained(t))
                || self.e.score.sustained(t))
    }
    pub fn pressure_eligible(&self, s: &Step) -> bool {
        (self.base.phase == Running
            && self
                .base
                .brake
                .as_ref()
                .is_some_and(|b| b.pressure_eligible))
            || (!s.sustained && s.veto == Some(true) && self.sustained_stop(s.sample.time_ms))
    }
    pub fn step(&mut self, s: &Step) -> (Option<bool>, bool) {
        let veto = self.base.step(s, Some(self.phase));
        let brake = self.base.confirm_release(s);
        self.update(s);
        (veto, brake)
    }
    fn update(&mut self, s: &Step) {
        let t = s.sample.time_ms;
        if s.gap > GAP_MS {
            self.clear()
        }
        let favors_stop = s.p >= Some(0.5) && !s.sustained;
        let mut settled = false;
        if let Some(p) = s.p {
            let continuous = self.last.is_some_and(|last| t - last <= SCORE_GAP);
            settled = continuous && self.e.previous_veto && s.quiet;
            if !continuous {
                self.e = Evidence::default()
            }
            self.e.previous_veto = s.veto == Some(true) || s.suppressed;
            self.last = Some(t);
            if favors_stop {
                self.e.peak = Some(t)
            }
            let magnetic_run = s.veto == Some(true) && p < 0.5 && s.rest.is_some_and(|r| r < 0.5);
            // Don't carry a stop peak into a smooth stretch after both motion
            // models and the magnetic veto have confirmed continued travel.
            if self.base.phase == Running && self.observed && magnetic_run {
                if t - *self.e.magnetic_run.get_or_insert(t) >= VIBRATION_STOP_EVIDENCE_MS {
                    self.e.peak = None;
                }
            } else {
                self.e.magnetic_run = None;
            }
            // A stop and the start of its next vibration-only departure
            // must not use the same stop streak when the field is missing.
            let residual = self.phase == Stop
                && self.e.vibrating.is_none()
                && s.veto.is_none()
                && !s.sustained
                && p >= STOP_PROBABILITY;
            let vibrating = (!residual && s.rest.is_some_and(|r| r <= 0.2)) || magnetic_run;
            let bridge = s.rest.is_some_and(|r| r < 0.5)
                && p < 0.5
                && s.magnetic_active
                && self.e.vibrating.is_some()
                && self.e.stable_at.is_some_and(|last| t - last <= 4000.);
            // Clear even a bridged streak, without disturbing a confirmed run.
            if self.phase != Running
                && (vibrating || bridge)
                && walking_cadence(s.frames, t / 1000.)
            {
                self.e.vibrating = None;
                self.e.stable_at = None;
            } else if vibrating {
                self.e.vibrating.get_or_insert(t);
                self.e.stable_at = Some(t);
            } else if !bridge {
                self.e.vibrating = None;
                self.e.stable_at = None
            }
            if s.rest >= Some(0.7) && !s.sustained {
                self.e.rest.get_or_insert(t);
            } else {
                self.e.rest = None
            }
        }
        let raw = self.base.phase;
        if raw != self.previous {
            self.phase = raw;
            self.previous = raw;
            self.clear();
            return;
        }
        if self.phase == Waiting && s.mid_leg.moving {
            self.run(t, t);
            return;
        }
        let Some(p) = s.p else { return };
        if let Some(start) = self.e.vibrating
            && t - start >= VIBRATION_MS
        {
            if self.phase == Stop
                && s.check_dwell
                && (favors_stop || dwell_vibration(s.frames, t / 1000.))
            {
                self.e.vibrating = None;
                self.e.stable_at = None;
                return;
            }
            if self.phase != Running {
                self.vibration_at = Some(t);
                self.vibration_start = Some(start);
                self.base.reset_detector();
            }
            self.observed = true;
            self.phase = Running;
        }
        // A vibration departure leaves the raw detector waiting/stopped.
        let mut primary = false;
        if self.phase == Running && self.observed && raw != Running && s.primary() && !s.sustained {
            self.e.score.high.get_or_insert(t);
            if s.veto == Some(true) || s.suppressed {
                self.e.score.above = None
            } else {
                primary = s.ready(&mut self.e.score, settled) >= s.score_window()
                    && (raw != Stop || s.veto.is_none() || s.quiet)
            }
        } else {
            self.e.score = Streak::default()
        }
        let rest = self.phase == Running
            && self.observed
            && self
                .e
                .rest
                .is_some_and(|start| t - start >= VIBRATION_STOP_EVIDENCE_MS)
            && self.e.peak.is_some_and(|peak| t - peak <= 10000.)
            && s.veto != Some(true)
            && !s.suppressed
            && (raw != Running || s.quiet)
            && (raw != Stop || s.veto.is_none() || (s.quiet && p >= 0.5));
        if primary || rest {
            self.stop(t);
            self.base.from_vibration = true
        }
    }
}
