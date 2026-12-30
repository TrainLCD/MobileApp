use super::*;

#[derive(Default, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Phase {
    #[default]
    Waiting,
    Accelerating,
    Cruising,
    Braking,
    Stopped,
    Invalid,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Estimate {
    phase: Phase,
    pub(super) reason: Option<String>,
    distance_m: f64,
    imu_distance_m: f64,
    speed_mps: f64,
    imu_speed_mps: f64,
    sigma_m: f64,
    elapsed_seconds: Option<f64>,
    pub(super) arrival_candidate: bool,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Estimator {
    leg: Leg,
    last: Option<f64>,
    received: Option<f64>,
    pending_gap: Option<f64>,
    pub start: Option<f64>,
    pub phase: Phase,
    reason: Option<String>,
    pub axis: Option<Vector>,
    calibration: Vector,
    calibration_seconds: f64,
    filtered: f64,
    x: f64,
    v: f64,
    imu_x: f64,
    imu_v: f64,
    p00: f64,
    p01: f64,
    p11: f64,
    handling_ms: f64,
    turn: f64,
    stopped_seconds: f64,
    braking: bool,
    moving: bool,
    last_eta: f64,
}
impl Estimator {
    pub fn new(leg: Leg, received: Option<f64>) -> Self {
        let mut state = Self {
            leg,
            received,
            p00: 4.,
            p11: 0.04,
            ..Default::default()
        };
        if !leg.distance_m.is_some_and(|d| d > 0. && d.is_finite()) {
            state.invalidate("missing-distance");
        }
        state
    }
    pub fn calibrating(&self) -> bool {
        self.phase == Phase::Waiting && self.calibration_seconds > 0.
    }
    pub fn departure() -> Self {
        Self::new(
            Leg {
                distance_m: Some(1500.),
                ..Default::default()
            },
            None,
        )
    }
    pub fn invalidate(&mut self, reason: &str) {
        if self.phase != Phase::Invalid {
            self.phase = Phase::Invalid;
            self.reason = Some(reason.into());
        }
    }
    pub fn snapshot(&self) -> Estimate {
        let elapsed = self
            .start
            .zip(self.last)
            .map(|(s, t)| ((t - s) / 1000.).max(0.));
        let sigma = self
            .p00
            .max(0.)
            .sqrt()
            .hypot(0.005 * elapsed.unwrap_or_default().powi(2));
        let arrival = self.handling_ms == 0.
            && self.phase == Phase::Stopped
            && self.moving
            && self.braking
            && self.leg.distance_m.is_some_and(|length| {
                let tolerance = (length * 0.08).clamp(20., 70.);
                sigma <= tolerance
                    && (length - self.x).abs() <= tolerance
                    && (length - self.imu_x).abs() <= tolerance
            })
            && self
                .leg
                .eta_seconds
                .is_none_or(|eta| elapsed.is_some_and(|e| e >= eta * 0.6));
        Estimate {
            phase: self.phase,
            reason: self.reason.clone(),
            distance_m: self.x,
            imu_distance_m: self.imu_x,
            speed_mps: self.v,
            imu_speed_mps: self.imu_v,
            sigma_m: sigma,
            elapsed_seconds: elapsed,
            arrival_candidate: arrival,
        }
    }
    pub fn observe(&mut self, now: f64, periodic: bool) -> Estimate {
        if self.phase != Phase::Invalid && self.received.is_some_and(|r| now - r > GAP_MS) {
            // Timers can overtake queued samples. Only a periodic observer gets a grace interval.
            if periodic && now - *self.pending_gap.get_or_insert(now) < GAP_MS {
                return Estimate {
                    phase: Phase::Invalid,
                    reason: Some("sample-gap".into()),
                    arrival_candidate: false,
                    ..self.snapshot()
                };
            }
            self.invalidate("sample-gap");
        }
        self.snapshot()
    }
    pub fn step(&mut self, s: &Sample, receipt: Option<f64>) {
        if self.phase == Phase::Invalid {
            return;
        }
        let t = s.time_ms;
        if !t.is_finite() {
            return self.invalidate("invalid-time");
        }
        if self.last.is_some_and(|prev| t <= prev) {
            return;
        }
        if receipt.is_some() {
            self.received = receipt;
            self.pending_gap = None
        }
        let Some(prev) = self.last.replace(t) else {
            return;
        };
        let dt = (t - prev) / 1000.;
        if dt > GAP_MS / 1000. {
            return self.invalidate("sample-gap");
        }
        let Some((a, rotation)) = s.horizontal().zip(s.finite_rotation()) else {
            return self.invalidate("missing-motion");
        };
        let norm = a.norm();
        let handling = rotation > MAX_ROTATION || norm > MAX_ACCEL;
        let Some(axis) = self.axis else {
            if handling
                || norm < DEPARTURE_ACCEL
                || (self.calibration_seconds > 0.
                    && a.dot(self.calibration) < 0.85 * norm * self.calibration.norm())
            {
                self.calibration = Vector::default();
                self.calibration_seconds = 0.;
                return;
            }
            self.calibration = self.calibration + a * dt;
            self.calibration_seconds += dt;
            if self.calibration_seconds < DEPARTURE_SECONDS {
                return;
            }
            self.v = self.calibration.norm();
            self.axis = Some(self.calibration * (1. / self.v));
            self.start = Some(t - self.calibration_seconds * 1000.);
            self.imu_v = self.v;
            self.x = self.v * self.calibration_seconds / 2.;
            self.imu_x = self.x;
            self.filtered = self.v / self.calibration_seconds;
            self.phase = Phase::Accelerating;
            return;
        };
        let along = a.dot(axis);
        if handling || (a - axis * along).norm() > 1.5 {
            self.handling_ms += t - prev;
            self.turn += rotation * dt;
            self.stopped_seconds = 0.;
            if self.handling_ms >= 500. || self.turn >= HANDLING_DEGREES {
                self.invalidate(if handling {
                    "device-motion"
                } else {
                    "transverse-motion"
                });
            }
            return;
        }
        self.handling_ms = 0.;
        self.turn = 0.;
        self.filtered += (along - self.filtered) * (1. - (-dt / 0.35).exp());
        let deadband = |a: f64| if a.abs() < 0.04 { 0. } else { a };
        let accel = deadband(self.filtered);
        // Use the measured projection for integration and filtered acceleration for phases.
        let control = deadband(along);
        let integrate = |v: &mut f64, x: &mut f64| {
            let old = *v;
            *v = (*v + control * dt).max(0.);
            *x += (old + *v) * dt / 2.;
        };
        integrate(&mut self.v, &mut self.x);
        integrate(&mut self.imu_v, &mut self.imu_x);
        let q = 0.25_f64.powi(2);
        self.p00 += 2. * dt * self.p01 + dt.powi(2) * self.p11 + q * dt.powi(4) / 4.;
        self.p01 += dt * self.p11 + q * dt.powi(3) / 2.;
        self.p11 += q * dt.powi(2);
        self.moving |= self.imu_v > 3.;
        self.braking |= self.moving && accel < -0.2;
        self.stopped_seconds = if self.imu_v < 0.6 && accel.abs() < 0.15 && self.braking {
            self.stopped_seconds + dt
        } else {
            0.
        };
        self.phase = if self.stopped_seconds >= 2. {
            self.v = 0.;
            self.imu_v = 0.;
            Phase::Stopped
        } else if accel > 0.15 {
            Phase::Accelerating
        } else if accel < -0.15 {
            Phase::Braking
        } else {
            Phase::Cruising
        };
        // ETA never corrects the independent IMU track.
        let elapsed = (t - self.start.unwrap_or(t)) / 1000.;
        if let Some((length, eta)) = self.leg.distance_m.zip(self.leg.eta_seconds)
            && elapsed < eta
            && self.imu_v > 2.
            && elapsed - self.last_eta >= 10.
        {
            self.last_eta = elapsed;
            let r = (length * 0.4).max(100.).powi(2);
            let innovation = length * elapsed / eta - self.x;
            let k0 = self.p00 / (self.p00 + r);
            let k1 = self.p01 / (self.p00 + r);
            self.x = (self.x + k0 * innovation).max(0.);
            self.v = (self.v + k1 * innovation).max(0.);
            self.p11 -= k1 * self.p01;
            self.p00 *= 1. - k0;
            self.p01 *= 1. - k0;
        }
    }
}
