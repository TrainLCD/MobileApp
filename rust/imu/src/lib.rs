//! One ordered stream per sensor owner. All clocks come from the caller.
mod brake;
mod detector;
mod estimate;
mod features;
mod ffi;
mod gps;
mod guidance;
mod live;
mod mid_leg;
mod profile;
mod sensor;
mod trial;

use estimate::Estimator;
use serde::{Deserialize, Serialize};
use std::ops::{Add, Mul, Sub};
use trial::Trial;

const GAP_MS: f64 = 500.;
const MAX_ROTATION: f64 = 15.;
const HANDLING_DEGREES: f64 = 15.;
const MAX_ACCEL: f64 = 2.5;
const DEPARTURE_ACCEL: f64 = 0.3;
const DEPARTURE_SECONDS: f64 = 1.;
const STOP_PROBABILITY: f64 = 0.65;
const SCORE_GAP: f64 = 800.;
const VIBRATION_MS: f64 = 12_000.;
const BRAKE_WINDOW: f64 = 2000.;
const BRAKE_MEMORY: f64 = 24_000.;
const REST_WINDOW: f64 = 3000.;
const SUSTAINED: f64 = 0.55;

#[derive(Clone, Copy, Default, Deserialize, Serialize, Debug)]
struct Vector {
    x: f64,
    y: f64,
    z: f64,
}
impl Add for Vector {
    type Output = Self;
    fn add(self, b: Self) -> Self {
        Self {
            x: self.x + b.x,
            y: self.y + b.y,
            z: self.z + b.z,
        }
    }
}
impl Sub for Vector {
    type Output = Self;
    fn sub(self, b: Self) -> Self {
        self + b * -1.
    }
}
impl Mul<f64> for Vector {
    type Output = Self;
    fn mul(self, k: f64) -> Self {
        Self {
            x: self.x * k,
            y: self.y * k,
            z: self.z * k,
        }
    }
}
impl Vector {
    fn dot(self, b: Self) -> f64 {
        self.x * b.x + self.y * b.y + self.z * b.z
    }
    fn norm(self) -> f64 {
        // Scaled sum of squares, as in Math.hypot.
        let max = self.x.abs().max(self.y.abs()).max(self.z.abs());
        if max == 0. {
            return 0.;
        }
        let mut sum = 0.;
        let mut correction = 0.;
        for n in [self.x, self.y, self.z] {
            let term = (n / max).powi(2) - correction;
            let next = sum + term;
            correction = (next - sum) - term;
            sum = next;
        }
        max * sum.sqrt()
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Rotation {
    alpha: f64,
    beta: f64,
    gamma: f64,
    timestamp: Option<f64>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    time_ms: f64,
    acceleration: Option<Vector>,
    acceleration_including_gravity: Vector,
    rotation_deg_per_second: Option<f64>,
    rotation: Option<Rotation>,
}
impl Sample {
    // A present rotation event can overflow when its components are combined.
    // Consume its timestamp, but treat the resulting rate as missing in both models.
    fn finite_rotation(&self) -> Option<f64> {
        self.rotation_deg_per_second.filter(|rate| rate.is_finite())
    }

    fn horizontal(&self) -> Option<Vector> {
        let a = self.acceleration?;
        let gravity = self.acceleration_including_gravity - a;
        let norm = gravity.norm();
        if !(7. ..=12.).contains(&norm) || !a.norm().is_finite() {
            return None;
        }
        let up = gravity * (1. / norm);
        Some(a - up * a.dot(up))
    }
}

#[derive(Default, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Leg {
    distance_m: Option<f64>,
    eta_seconds: Option<f64>,
    departure_ms: Option<f64>,
    mid_leg_start_ms: Option<f64>,
    #[serde(default)]
    tracks_departure: bool,
}
impl Leg {
    fn eligible(&self, t: f64) -> Option<f64> {
        self.departure_ms.filter(|d| self.in_window(t, *d))
    }
    fn in_window(&self, t: f64, start: f64) -> bool {
        self.eta_seconds
            .is_some_and(|eta| eta > 0. && (t - start) / 1000. >= eta * 0.6)
    }
}

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct Comparison {
    observed_ms: f64,
    accepted_ms: f64,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Event {
    RestoreImu {
        state: ImuState,
    },
    Live {
        input: live::Input,
    },
    Gps {
        #[serde(flatten)]
        input: gps::Input,
        #[serde(default)]
        checkpoint: bool,
    },
    DeviceMotion {
        data: sensor::Measurement,
        received_at_ms: Option<f64>,
        magnetic: bool,
        leg: Option<Leg>,
        pressure: Option<trial::Pressure>,
    },
    Profile {
        recording: profile::Recording,
    },
    Snapshot,
    TrialStatus,
    IncompleteMotion {
        time_ms: Option<f64>,
    },
    ResetTrial,
    Field {
        time_ms: f64,
        magnitude: f64,
    },
    Moving {
        time_ms: f64,
        #[serde(default)]
        report_accepted: bool,
    },
    Stopped {
        time_ms: f64,
    },
    Applied {
        comparison: Option<Comparison>,
    },
    Motion {
        #[serde(default)]
        diagnostics: bool,
        sample: Sample,
        magnetic: bool,
        leg: Option<Leg>,
        pressure: Option<trial::Pressure>,
    },
    Leg {
        leg: Leg,
        received_at_ms: Option<f64>,
    },
    Estimate {
        sample: Sample,
        received_at_ms: Option<f64>,
    },
    Observe {
        now_ms: f64,
        periodic: bool,
    },
    Invalidate {
        reason: String,
    },
}

// One IMU owner per session. Do not copy subscriptions, measurement
// windows, route callbacks or live packet delivery state across owners.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum ImuState {
    Trial(Box<Trial>),
    Estimator(Box<Estimator>),
}

pub struct Session {
    live: live::Feed,
    gps: gps::Pipeline,
    guidance: Option<Box<guidance::History>>,
    trial: Trial,
    estimator: Option<Estimator>,
    // The guidance listener advances even if the classifier rejects gravity
    // and clears its previous frame. Do not accept a retry of that timestamp.
    last_device_ms: Option<f64>,
}
impl Default for Session {
    fn default() -> Self {
        Self {
            live: live::Feed::default(),
            trial: Trial::new(),
            gps: gps::Pipeline::default(),
            guidance: None,
            estimator: None,
            last_device_ms: None,
        }
    }
}
impl Session {
    /// Input and output are single JSON values, identical for replay and the mobile bridge.
    pub fn send(&mut self, input: &str) -> Result<String, String> {
        if input.trim_start().starts_with('[') {
            return guidance::send(&mut self.guidance, input);
        }
        let received = std::time::Instant::now();
        let event: Event = serde_json::from_str(input).map_err(|e| e.to_string())?;
        use Event::*;
        // A native motion callback cannot run between recording a control
        // and applying it: both happen under this session's single send lock.
        self.live.record_control(&event);
        match event {
            RestoreImu { state } => match state {
                ImuState::Trial(trial) if self.estimator.is_none() => {
                    self.trial = *trial;
                    self.last_device_ms = None;
                }
                ImuState::Estimator(estimator) if self.estimator.is_some() => {
                    self.estimator = Some(*estimator);
                }
                _ => return Err("wrong IMU owner".into()),
            },
            Gps { input, checkpoint } => return self.gps.request(input, checkpoint),
            Live { input } => return self.live_input(input, received),
            DeviceMotion {
                data,
                received_at_ms,
                magnetic,
                leg,
                pressure,
            } => return self.device_motion(data, received_at_ms, magnetic, leg, pressure),
            Profile { recording } => return recording.run(),
            IncompleteMotion { time_ms } => self.trial.incomplete_motion(time_ms),
            TrialStatus => {
                let (phase, above) = self.trial.status();
                return Ok(serde_json::json!({
                    "phase": phase,
                    "lastMotionTimeMs":self.trial.last(),
                    "aboveThresholdMs": above,
                    "restartLookbackMs": self.trial.lookback()
                })
                .to_string());
            }
            ResetTrial => {
                self.trial = Trial::new();
                self.last_device_ms = None;
            }
            Field { time_ms, magnitude } => {
                return Ok(self.trial.field(time_ms, magnitude).to_string());
            }
            Moving {
                time_ms,
                report_accepted,
            } => {
                // Older JS bundles expect a null response for this control.
                let accepted = self.trial.moving(time_ms);
                if report_accepted {
                    return Ok(accepted.to_string());
                }
            }
            Stopped { time_ms } => self.trial.stop(time_ms),
            Applied { comparison } => self.trial.applied(comparison),
            Motion {
                diagnostics,
                sample,
                magnetic,
                leg,
                pressure,
            } => {
                #[derive(Serialize)]
                #[serde(rename_all = "camelCase")]
                struct ResultFrame {
                    #[serde(skip_serializing_if = "Option::is_none")]
                    calibrating: Option<bool>,
                    decision: Option<trial::Observation>,
                    last_motion_time_ms: Option<f64>,
                    restart_lookback_ms: f64,
                }
                // A rejected device frame clears Trial::last(), but switching to
                // normalized input must not reopen the device listener's clock.
                let decision = if self
                    .last_device_ms
                    .is_some_and(|last| sample.time_ms <= last)
                {
                    None
                } else {
                    self.trial.step(sample, magnetic, leg, pressure)
                };
                return serde_json::to_string(&ResultFrame {
                    calibrating: diagnostics.then(|| self.trial.calibrating()),
                    decision,
                    last_motion_time_ms: self.trial.last(),
                    restart_lookback_ms: self.trial.lookback(),
                })
                .map_err(|e| e.to_string());
            }
            Leg {
                leg,
                received_at_ms,
            } => self.estimator = Some(Estimator::new(leg, received_at_ms)),
            event => {
                let state = self.estimator.as_mut().ok_or("missing leg")?;
                let result = match event {
                    Snapshot => state.snapshot(),
                    Estimate {
                        sample,
                        received_at_ms,
                    } => {
                        state.step(&sample, received_at_ms);
                        state.snapshot()
                    }
                    Observe { now_ms, periodic } => state.observe(now_ms, periodic),
                    Invalidate { reason } => {
                        state.invalidate(&reason);
                        state.snapshot()
                    }
                    _ => unreachable!(),
                };
                return serde_json::to_string(&result).map_err(|e| e.to_string());
            }
        }
        Ok("null".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use detector::Phase;
    fn sample(t: f64, x: f64) -> Sample {
        Sample {
            time_ms: t,
            acceleration: Some(Vector { x, y: 0., z: 0. }),
            acceleration_including_gravity: Vector { x, y: 0., z: 9.81 },
            rotation_deg_per_second: Some(0.),
            rotation: None,
        }
    }

    #[test]
    fn trial_preserves_running_across_gap_but_not_the_score_window() {
        let mut trial = Trial::new();
        for i in 0..=240 {
            let x = if i < 40 {
                0.
            } else if i < 60 {
                0.5
            } else {
                (i as f64 * 1.1).sin() * 0.7
            };
            let decision = trial.step(sample(i as f64 * 100., x), false, None, None);
            if i == 240 {
                let score = decision.unwrap();
                assert_eq!(score.guarded_restart, Phase::Running);
                assert!((score.stop_probability.unwrap() - 0.1337398884185849).abs() <= 1e-12);
            }
        }
        for i in 0..=240 {
            let decision = trial.step(sample(25100. + i as f64 * 100., 0.), false, None, None);
            if i == 240 {
                assert_eq!(decision.unwrap().guarded_restart, Phase::Running)
            } else {
                assert!(decision.is_none())
            }
        }
    }

    #[test]
    fn sync_retains_history_and_a_fresh_ride_does_not() {
        let mut trial = Trial::new();
        for i in 0..240 {
            trial.step(sample(i as f64 * 100., 0.), false, None, None);
        }
        trial.stop(23900.);
        let next = sample(24000., 0.);
        let decision = trial.step(next, false, None, None).unwrap();
        assert_eq!(decision.guarded_restart, Phase::Stop);
        assert!(decision.stop_probability.is_some());
        assert!(Trial::new().step(next, false, None, None).is_none());
    }

    #[test]
    fn duplicate_sensor_times_cannot_renew_receipt_freshness() {
        let mut state = Estimator::departure();
        state.step(&sample(100., 0.), Some(1100.));
        state.step(&sample(100., 0.), Some(1600.));
        assert!(state.observe(1600., true).reason.is_none());
        assert_eq!(
            state.observe(1601., true).reason.as_deref(),
            Some("sample-gap")
        );
        assert!(state.snapshot().reason.is_none());
        state.step(&sample(200., 0.), Some(1750.));
        assert!(state.observe(2101., true).reason.is_none());
        assert_eq!(
            state.observe(2251., false).reason.as_deref(),
            Some("sample-gap")
        );
    }
}
