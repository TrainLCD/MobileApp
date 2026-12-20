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
    rotation_rate: Option<Rotation>,
    rotation: Option<Rotation>,
}

fn millis(timestamp: Option<f64>) -> Option<f64> {
    timestamp
        .map(|seconds| seconds * 1000.)
        .filter(|ms| ms.is_finite() && *ms >= 0.)
}

impl Measurement {
    fn sample(self) -> Option<Sample> {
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
        Some(Sample {
            time_ms,
            acceleration: Some(acceleration.value),
            acceleration_including_gravity: total.value,
            rotation_deg_per_second: rate,
            rotation: self.rotation,
        })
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
    #[test]
    fn invalid_gravity_cannot_reopen_the_same_device_timestamp() {
        let mut session = Session::default();
        let event = |z| {
            serde_json::json!({
                "kind": "deviceMotion",
                "magnetic": false,
                "data": {
                    "acceleration": {"x":0, "y":0, "z":0, "timestamp":1},
                    "accelerationIncludingGravity": {"x":0, "y":0, "z":z, "timestamp":1},
                    "rotationRate": {"alpha":0, "beta":0, "gamma":0, "timestamp":1}
                }
            })
            .to_string()
        };
        session.send(&event(0.)).unwrap();
        session.send(&event(9.81)).unwrap();
        assert_eq!(session.trial.last(), None);
        session.send(r#"{"kind":"resetTrial"}"#).unwrap();
        session.send(&event(9.81)).unwrap();
        assert_eq!(session.trial.last(), Some(1000.));
    }
}
