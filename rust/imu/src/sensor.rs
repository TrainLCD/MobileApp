//! The native feed accepts Expo's per-component timestamps in seconds.
//! During parallel runs the reference still consumes normalized samples in JS.
use super::*;

#[derive(Deserialize)]
struct TimedVector {
    #[serde(flatten)]
    value: Vector,
    timestamp: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Measurement {
    acceleration: Option<TimedVector>,
    acceleration_including_gravity: Option<TimedVector>,
    raw_gravity: Option<TimedVector>,
    rotation_rate: Option<Rotation>,
    rotation: Option<Rotation>,
}

fn millis(timestamp: Option<f64>) -> Option<f64> {
    timestamp
        .map(|seconds| seconds * 1000.)
        .filter(|ms| ms.is_finite() && *ms >= 0.)
}

impl Measurement {
    pub(super) fn total(&self) -> Option<Vector> {
        self.acceleration_including_gravity
            .as_ref()
            .map(|raw| raw.value)
    }

    pub(super) fn time(&self) -> Option<f64> {
        millis(self.acceleration.as_ref()?.timestamp)
    }

    pub(super) fn sample(self) -> Option<Sample> {
        let acceleration = self.acceleration?;
        let time_ms = millis(acceleration.timestamp)?;
        let within =
            |timestamp| millis(timestamp).is_some_and(|other| (other - time_ms).abs() <= GAP_MS);
        let total = self
            .acceleration_including_gravity
            .filter(|v| within(v.timestamp))?;
        let rate = self.rotation_rate.filter(|r| within(r.timestamp)).map(|r| {
            Vector {
                x: r.alpha,
                y: r.beta,
                z: r.gamma,
            }
            .norm()
        });
        let sample = Sample {
            time_ms,
            acceleration: Some(acceleration.value),
            acceleration_including_gravity: total.value,
            rotation_deg_per_second: rate,
            rotation: self.rotation,
        };
        // See readMotionSample. The Expo total carries the accelerometer's
        // timestamp, not the clock of the gravity used to construct it.
        if let Some(g) = self.raw_gravity {
            if !within(g.timestamp) {
                return None;
            }
            if acceleration.timestamp == g.timestamp
                && total.timestamp != g.timestamp
                && rate.is_some()
                && sample.horizontal().is_none()
            {
                let aligned = Sample {
                    acceleration_including_gravity: acceleration.value - g.value,
                    ..sample
                };
                if aligned.horizontal().is_some() {
                    return Some(aligned);
                }
            }
        }
        Some(sample)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    time_ms: f64,
    decision: Option<trial::Observation>,
    arrival_candidate: bool,
}

impl Session {
    // The native host sends controls (leg, moving, stopped, applied, resetTrial)
    // in the same ordered stream. Only decisions and distance candidates leave it.
    pub(super) fn device_motion(
        &mut self,
        data: Measurement,
        received_at_ms: Option<f64>,
        magnetic: bool,
        leg: Option<Leg>,
        pressure: Option<trial::Pressure>,
    ) -> Result<String, String> {
        let Some(sample) = data.sample() else {
            return Ok("null".into());
        };
        let t = sample.time_ms;
        // As in the guidance listener, incomplete packets do not refresh the clock.
        if sample.rotation_deg_per_second.is_none()
            || self.last_device_ms.is_some_and(|prev| t <= prev)
            || self.trial.last().is_some_and(|prev| t <= prev)
        {
            return Ok("null".into());
        }
        self.last_device_ms = Some(t);
        let decision = self.trial.step(sample, magnetic, leg, pressure);
        let arrival_candidate = self.estimator.as_mut().is_some_and(|state| {
            state.step(&sample, received_at_ms);
            state.snapshot().arrival_candidate
        });
        if decision.is_none() && !arrival_candidate {
            return Ok("null".into());
        }
        serde_json::to_string(&Update {
            time_ms: t,
            decision,
            arrival_candidate,
        })
        .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn measurement(seconds: f64, z: f64, rate: f64) -> String {
        serde_json::json!({
            "kind": "deviceMotion",
            "magnetic": false,
            "data": {
                "acceleration": {"x":0, "y":0, "z":0, "timestamp":seconds},
                "accelerationIncludingGravity": {"x":0, "y":0, "z":z, "timestamp":seconds},
                "rotationRate": {"alpha":rate, "beta":rate, "gamma":rate, "timestamp":seconds}
            }
        })
        .to_string()
    }

    #[test]
    fn overflowing_rotation_resets_the_score_window_and_invalidates_distance() {
        let mut session = Session::default();
        session
            .send(r#"{"kind":"leg","leg":{"distanceM":300}}"#)
            .unwrap();
        for i in 0..240 {
            session
                .send(&measurement(i as f64 / 10., 9.81, 0.))
                .unwrap();
        }
        // Each component is finite, but the norm overflows at the first score.
        let output = session.send(&measurement(24., 9.81, 1.1e308)).unwrap();
        assert_eq!(output, "null");
        assert_eq!(session.trial.last(), None);
        let state = session.estimator.as_ref().unwrap().snapshot();
        assert_eq!(state.reason.as_deref(), Some("missing-motion"));
        // Fast, finite rotation is still a valid sample for the next window.
        session.send(&measurement(24.1, 9.81, 20.)).unwrap();
        assert_eq!(session.trial.last(), Some(24100.));
    }

    #[test]
    fn invalid_gravity_cannot_reopen_the_same_device_timestamp() {
        let mut session = Session::default();
        let event = |z| measurement(1., z, 0.);
        let normalized = |time_ms| {
            serde_json::json!({
                "kind": "motion",
                "magnetic": false,
                "sample": {
                    "timeMs": time_ms,
                    "acceleration": {"x":0, "y":0, "z":0},
                    "accelerationIncludingGravity": {"x":0, "y":0, "z":9.81},
                    "rotationDegPerSecond": 0
                }
            })
            .to_string()
        };
        session.send(&event(0.)).unwrap();
        session.send(&event(9.81)).unwrap();
        assert_eq!(session.trial.last(), None);
        for t in [900., 1000.] {
            session.send(&normalized(t)).unwrap();
            assert_eq!(session.trial.last(), None);
        }
        session.send(&normalized(1100.)).unwrap();
        assert_eq!(session.trial.last(), Some(1100.));
        session.send(r#"{"kind":"resetTrial"}"#).unwrap();
        session.send(&event(9.81)).unwrap();
        assert_eq!(session.trial.last(), Some(1000.));
    }
}
