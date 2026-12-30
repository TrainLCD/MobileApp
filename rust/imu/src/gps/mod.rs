//! GPS has its own lifetime: changing lines replaces the ordered route,
//! without resetting the OS delivery clock or the smoothing references.
mod filter;
pub(super) mod geometry;

pub(crate) use filter::BAD_M;
use filter::{Filter, Fix, Outcome};
use geometry::{Point, Preferred, Radii, Station, nearest};
use serde::{Deserialize, Serialize};

// Simulation and manual positioning can write the displayed location without
// going through the OS delivery filter. They must not seed its next EMA.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Position {
    Filtered,
    External(Option<Point>),
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(super) enum Input {
    Probe {
        timestamp: Option<f64>,
        now_ms: f64,
    },
    Fix(Fix),
    Begin {
        timestamp: Option<f64>,
        now_ms: f64,
        accuracy: Option<f64>,
        positive_infinity: bool,
        max_accuracy: Option<f64>,
    },
    Finish(Fix),
    Route {
        stations: Vec<Station>,
    },
    Nearest {
        position: Position,
        current: Option<Preferred>,
        next: Option<Preferred>,
    },
    Threshold {
        current: Option<Point>,
        next: Option<Point>,
    },
    Effective {
        base: Radii,
        accuracy: Option<f64>,
        target_speed: Option<f64>,
    },
    Restore {
        state: String,
    },
    ResetClock,
    ResetFilter,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Pipeline {
    last_timestamp: f64,
    filter: Filter,
    accepted: Option<Point>,
    #[serde(skip)]
    route: Vec<Station>,
}

fn json(value: impl Serialize) -> Result<String, String> {
    serde_json::to_string(&value).map_err(|e| e.to_string())
}

impl Pipeline {
    fn baseline(&self, now_ms: f64) -> f64 {
        if self.last_timestamp > now_ms + 5000. {
            0.
        } else {
            self.last_timestamp
        }
    }

    fn begin(&mut self, timestamp: Option<f64>, now_ms: f64) -> Result<(), Outcome> {
        let timestamp = timestamp.ok_or(Outcome::RejectedAsDuplicate)?;
        self.last_timestamp = self.baseline(now_ms);
        if timestamp <= self.last_timestamp {
            return Err(Outcome::RejectedAsDuplicate);
        }
        // Both one-shot and continuous fixes consume their timestamp, even
        // when the accuracy filter later rejects the delivery.
        self.last_timestamp = timestamp;
        Ok(())
    }

    // Acknowledgement and checkpoint travel in the same reply. Keep the
    // ordered route out of this bounded snapshot; the app already owns it.
    pub(super) fn request(&mut self, input: Input, checkpoint: bool) -> Result<String, String> {
        let reply = self.send(input)?;
        if checkpoint {
            let state = json(&self)?;
            Ok(format!("[{reply},{}]", json(state)?))
        } else {
            Ok(reply)
        }
    }

    fn send(&mut self, input: Input) -> Result<String, String> {
        // Only eligible deliveries may advance the app's stateful ETA hold.
        match input {
            Input::Begin {
                timestamp,
                now_ms,
                accuracy,
                positive_infinity,
                max_accuracy,
            } => {
                if let Err(reason) = self.begin(timestamp, now_ms) {
                    return json(reason);
                }
                if filter::outlier(accuracy, positive_infinity, max_accuracy) {
                    self.filter.outlier = true;
                    return json(Outcome::RejectedByAccuracy);
                }
                return json(Outcome::Accepted);
            }
            Input::Finish(fix) => return self.result(Ok(fix)),
            Input::Fix(fix) => {
                let delivery = self.begin(fix.timestamp, fix.now_ms).map(|_| fix);
                return self.result(delivery);
            }
            Input::Restore { state } => {
                let mut restored: Self = serde_json::from_str(&state).map_err(|e| e.to_string())?;
                restored.route = std::mem::take(&mut self.route);
                *self = restored;
            }
            Input::ResetClock => {
                self.last_timestamp = 0.;
            }
            Input::ResetFilter => {
                self.filter = Filter::default();
                self.accepted = None;
            }
            Input::Probe { timestamp, now_ms } => {
                return json(timestamp.is_some_and(|t| t > self.baseline(now_ms)));
            }
            Input::Route { stations } => self.route = stations,
            Input::Nearest {
                position,
                current,
                next,
            } => {
                let point = match position {
                    Position::Filtered => self.accepted,
                    Position::External(point) => point,
                };
                return json(nearest(&self.route, point, current, next));
            }
            Input::Threshold { current, next } => return json(Radii::between(current, next)),
            Input::Effective {
                base,
                accuracy,
                target_speed,
            } => return json(base.effective(accuracy, target_speed)),
        }
        Ok("null".into())
    }
    fn result(&mut self, delivery: Result<Fix, Outcome>) -> Result<String, String> {
        let delivery = delivery.and_then(|fix| self.filter.update(fix));
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct ResultFrame<'a> {
            outcome: Outcome,
            point: Option<Point>,
            history: &'a [f64],
            skip_smoothing: bool,
            outlier: bool,
        }
        let (outcome, point) = match delivery {
            Ok(p) => {
                self.accepted = Some(p);
                (Outcome::Accepted, self.accepted)
            }
            Err(reason) => (reason, None),
        };
        json(ResultFrame {
            outcome,
            point,
            history: &self.filter.history,
            skip_smoothing: self.filter.skip_smoothing,
            outlier: self.filter.outlier,
        })
    }
}
#[cfg(test)]
mod tests {
    use crate::Session;

    const FIX: &str = r#"{"kind":"gps","op":"fix","timestamp":1000.25,"nowMs":1001,"point":{"latitude":35,"longitude":139},"accuracy":10,"maxAccuracy":1500,"ios":true,"etaRejected":false}"#;
    const ROUTE: &str = r#"{"kind":"gps","op":"route","stations":[{"id":8,"point":null},{"id":9,"point":{"latitude":35,"longitude":139}}]}"#;
    const NEAREST: &str = r#"{"kind":"gps","op":"nearest","position":"filtered"}"#;
    const FIELD: &str = r#"{"kind":"field","timeMs":1000,"magnitude":45}"#;

    #[test]
    fn sessions_isolate_gps_and_imu_clocks_and_routes() {
        let mut a = Session::default();
        let mut b = Session::default();
        assert_eq!(a.send(FIELD).unwrap(), "true");
        assert!(a.send(FIX).unwrap().contains("\"accepted\""));
        a.send(ROUTE).unwrap();
        a.send(r#"{"kind":"resetTrial"}"#).unwrap();
        assert!(a.send(FIX).unwrap().contains("\"rejectedAsDuplicate\""));
        assert_eq!(a.send(NEAREST).unwrap(), r#"{"id":9,"routeIndex":1}"#);
        assert!(b.send(FIX).unwrap().contains("\"accepted\""));
        assert_eq!(b.send(NEAREST).unwrap(), "null");
        assert_eq!(a.send(FIELD).unwrap(), "true");
        a.send(r#"{"kind":"gps","op":"resetFilter"}"#).unwrap();
        assert_eq!(a.send(NEAREST).unwrap(), "null");
        assert_eq!(a.send(FIELD).unwrap(), "false");
    }

    #[test]
    fn recovery_keeps_underground_and_speed_history_separate_from_route() {
        use serde_json::{Value, json};
        for ios in [true, false] {
            let mut expected = Session::default();
            let mut actual = Session::default();
            for i in 1..=80 {
                let mut input: Value = serde_json::from_str(FIX).unwrap();
                input["ios"] = json!(ios);
                input["timestamp"] = json!(i * 1000);
                input["nowMs"] = json!(i * 1000);
                input["accuracy"] = json!(if i == 6 { 1500 } else { 12 });
                input["point"]["latitude"] = json!(35. + (i / 24) as f64 + i as f64 * 0.0001);
                input["etaRejected"] = json!(i == 7);
                let uninterrupted = expected.send(&input.to_string()).unwrap();
                actual.send(ROUTE).unwrap();
                input["checkpoint"] = json!(true);
                let reply = actual.send(&input.to_string()).unwrap();
                let (answer, state): (Value, String) = serde_json::from_str(&reply).unwrap();
                assert_eq!(
                    answer,
                    serde_json::from_str::<Value>(&uninterrupted).unwrap()
                );
                let saved: Value = serde_json::from_str(&state).unwrap();
                assert!(saved.get("route").is_none());
                assert!(saved["filter"]["history"].as_array().unwrap().len() <= 12);
                actual = Session::default();
                actual
                    .send(&json!({"kind":"gps","op":"restore","state":state}).to_string())
                    .unwrap();
            }
        }
    }

    #[test]
    fn invalid_route_does_not_partially_replace_the_last_one() {
        let mut session = Session::default();
        session.send(FIX).unwrap();
        session.send(ROUTE).unwrap();
        assert!(
            session
                .send(r#"{"kind":"gps","op":"route","stations":[{"id":1,"point":{"latitude":1}}]}"#)
                .is_err()
        );
        assert_eq!(session.send(NEAREST).unwrap(), r#"{"id":9,"routeIndex":1}"#);
        session
            .send(r#"{"kind":"gps","op":"route","stations":[]}"#)
            .unwrap();
        assert_eq!(session.send(NEAREST).unwrap(), "null");
    }
}
