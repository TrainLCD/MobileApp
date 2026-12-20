//! Ride-level decisions. The bridge owns platform objects and effects. All
//! clocks, including elapsed time without a new fix, are explicit inputs.
mod changes;
mod position;
mod query;
mod stop;
#[cfg(test)]
mod tests;
pub(crate) mod update;

use super::gps::geometry::Point;
use serde::{Deserialize, Serialize};

const FRESH_MS: f64 = 10_000.;
const STOP_SPEED: f64 = 1.5;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
struct Stop {
    id: Option<i64>,
    index: Option<usize>,
}

#[derive(Deserialize)]
struct Fix {
    point: Option<Point>,
    timestamp: Option<f64>,
    accuracy: Option<f64>,
    speed: Option<f64>,
}
impl Fix {
    fn speed_at(&self, at: f64) -> Option<f64> {
        let timestamp = self.timestamp?;
        self.speed
            .filter(|v| *v >= 0. && timestamp <= at && at <= timestamp + FRESH_MS)
    }
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Route {
    bound: Option<Stop>,
    direction: Option<StringDirection>,
    train_type: Option<i64>,
    train_group: Option<i64>,
}
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
enum StringDirection {
    Inbound,
    Outbound,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Source {
    Imu,
    Gps,
    GpsCorrection,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
struct Visit {
    station: Stop,
    origin: Option<Stop>,
    timestamp: f64,
    source: Source,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Departure {
    target: Stop,
    observed_at: Option<f64>,
    approaching: bool,
    ambiguous: bool,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
struct Arrival {
    id: Option<i64>,
    at: f64,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
struct Outside {
    key: String,
    timestamp: f64,
    distance: f64,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Warning {
    Loop,
    Reverse,
}

// Approach is always submitted first. Only a later notification can still
// be waiting in the app when the selection or the settings change.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum QueuedNotice {
    Arrival,
    Wrong,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
struct Detection {
    next: Option<i64>,
    previous: f64,
    nearest: f64,
    increases: u64,
    warning: Option<Warning>,
}

#[derive(Default, Deserialize, Serialize, Clone, Copy, PartialEq)]
struct Notified {
    approach: Option<i64>,
    arrival: Option<i64>,
    wrong: Option<i64>,
}

#[derive(Default, Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct History {
    epoch: u64,
    route: Option<Route>,
    position: Option<Stop>,
    arrived: bool,
    approach: Option<Stop>,
    visit: Option<Visit>,
    departure: Option<Departure>,
    manual_at: Option<f64>,
    last_arrival: Option<Arrival>,
    outside: Option<Outside>,
    direction: Option<Detection>,
    notified: Notified,
}

// See encodeRideEvent. Serde reads each [tag, payload] in one pass. The
// outer array distinguishes this protocol from the GPS/IMU JSON objects.
#[derive(Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "camelCase")]
enum Message {
    Guidance(Box<Input>),
    // JSON framing for the CLI. The device passes these scalars directly.
    Update((String, Option<String>, Vec<Option<f64>>)),
    RideQuery(query::Query),
    RestoreGuidance(Box<History>),
}

pub(super) fn send(state: &mut Option<Box<History>>, input: &str) -> Result<String, String> {
    match serde_json::from_str(input).map_err(|e| e.to_string())? {
        Message::Guidance(input) => state.get_or_insert_with(Box::default).send(*input),
        Message::Update((op, text, fields)) => {
            let fields: Vec<_> = fields
                .into_iter()
                .map(|value| value.unwrap_or(f64::NAN))
                .collect();
            update::send(state, &op, text.as_deref(), &fields)
        }
        Message::RideQuery(query) => query.answer(),
        Message::RestoreGuidance(history) => {
            *state = Some(history);
            Ok("null".to_owned())
        }
    }
}

#[derive(Deserialize)]
struct Input {
    epoch: u64,
    at: f64,
    action: Action,
    // Omit to request a self-contained checkpoint in a standalone replay.
    // Late events can have an older epoch than the current checkpoint.
    #[serde(default)]
    base: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisitInput {
    station: Stop,
    origin: Option<Stop>,
    source: Source,
    timestamp: f64,
    same_visit: bool,
    arrived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DirectionInput {
    next: Option<i64>,
    timestamp: Option<f64>,
    point: Option<Point>,
    center: Option<Point>,
    reset: bool,
    #[serde(rename = "loop")]
    loop_line: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    content = "data",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Action {
    Route {
        route: Route,
        position: Option<Stop>,
        arrived: bool,
    },
    End,
    Manual {
        observed_at: Option<f64>,
        position: Stop,
        arrived: bool,
    },
    Fix(position::Observation),
    Clock(position::Observation),
    CancelNotice {
        field: QueuedNotice,
        id: i64,
        previous: Option<i64>,
    },
    Visit(VisitInput),
    Departure {
        origin: Option<Stop>,
        target: Option<Stop>,
        speed: Option<f64>,
        active: bool,
        arrived: bool,
        observed_at: Option<f64>,
        eligible: bool,
        previous: bool,
        same_schedule: bool,
    },
    ClearDeparture,
    Restart,
    Ambiguous,
    Eta {
        target: Stop,
        current: bool,
        clock_ms: f64,
        departure_ms: Option<f64>,
        seconds: Option<f64>,
        blocked: bool,
        gps: bool,
    },
    Stop(stop::Observation),
    Direction(DirectionInput),
}

#[derive(Serialize)]
struct Notice {
    kind: &'static str,
    station: Stop,
    at: f64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Effects {
    notices: Vec<Notice>,
    near: bool,
    accept_fix: bool,
    mark_eta: bool,
    wake_at: Option<f64>,
    hold: Option<&'static str>,
}

impl History {
    fn send(&mut self, input: Input) -> Result<String, String> {
        #[derive(Serialize)]
        struct Decision<'a> {
            state: &'a History,
            reason: &'static str,
            #[serde(flatten)]
            effects: Effects,
        }
        if input.base.is_some_and(|epoch| epoch != self.epoch) {
            return Err("guidance checkpoint mismatch".into());
        }
        let previous = input.base.map(|_| self.clone());
        let mut effects = Effects::default();
        let reason = if input.epoch != self.epoch
            || (self.route.is_none() && !matches!(input.action, Action::Route { .. }))
        {
            "stale"
        } else {
            self.apply(input.action, input.at, &mut effects)
        };
        if let Some(previous) = previous {
            return changes::encode(&previous, self, reason, effects);
        }
        serde_json::to_string(&Decision {
            state: self,
            reason,
            effects,
        })
        .map_err(|e| e.to_string())
    }

    fn apply(&mut self, action: Action, at: f64, effects: &mut Effects) -> &'static str {
        match action {
            Action::End => {
                *self = Self {
                    epoch: self.epoch + 1,
                    ..Self::default()
                };
                "ended"
            }
            Action::Route {
                route,
                position,
                arrived,
            } => {
                *self = Self {
                    epoch: self.epoch + 1,
                    route: Some(route),
                    position,
                    arrived,
                    ..Self::default()
                };
                "route"
            }
            Action::Manual {
                position,
                arrived,
                observed_at,
            } => {
                *self = Self {
                    epoch: self.epoch + 1,
                    route: self.route,
                    position: Some(position),
                    arrived,
                    notified: self.notified,
                    manual_at: observed_at,
                    ..Self::default()
                };
                "manual"
            }
            Action::Fix(input) => self.position(input, at, false, effects),
            Action::Clock(input) => self.position(input, at, true, effects),
            Action::CancelNotice {
                field,
                id,
                previous,
            } => {
                let slot = match field {
                    QueuedNotice::Arrival => &mut self.notified.arrival,
                    QueuedNotice::Wrong => &mut self.notified.wrong,
                };
                if *slot != Some(id) {
                    return "stale";
                }
                *slot = previous;
                "notice-cancelled"
            }
            Action::Visit(VisitInput {
                station,
                origin,
                source,
                timestamp,
                same_visit,
                arrived,
            }) => {
                self.position = Some(station);
                let previous = self.visit.filter(|_| same_visit);
                if let Some(visit) = previous
                    && arrived
                    && matches!(source, Source::Gps)
                {
                    self.visit = Some(Visit { station, ..visit });
                    return "same-visit";
                }
                if previous.is_none() || !matches!(source, Source::Gps) {
                    self.epoch += 1;
                }
                let (origin, source) = match source {
                    Source::GpsCorrection => (None, Source::Gps),
                    _ => (origin, source),
                };
                self.visit = Some(Visit {
                    station,
                    origin: previous.map_or(origin, |v| v.origin),
                    timestamp,
                    source,
                });
                if previous.is_some() {
                    "retain-origin"
                } else {
                    "new-visit"
                }
            }
            Action::Departure {
                origin,
                target,
                speed,
                active,
                arrived,
                observed_at,
                eligible,
                previous,
                same_schedule,
            } => {
                if !active && speed.is_some_and(|s| s <= STOP_SPEED) {
                    return "stationary";
                }
                let (Some(origin), Some(target)) = (origin, target) else {
                    return "ineligible";
                };
                if (!arrived && observed_at.is_none()) || !eligible {
                    return "ineligible";
                }
                if previous && (observed_at.is_none() || same_schedule) {
                    return "duplicate";
                }
                if !previous {
                    self.epoch += 1;
                }
                self.position = Some(origin);
                self.arrived = false;
                self.approach = None;
                if !previous || self.departure.is_none() {
                    self.departure = Some(Departure {
                        target,
                        observed_at,
                        approaching: false,
                        ambiguous: false,
                    });
                }
                "departure"
            }
            Action::ClearDeparture => {
                self.departure = None;
                "cleared"
            }
            Action::Restart => {
                if let Some(d) = &mut self.departure {
                    d.approaching = false;
                }
                self.approach = None;
                "restart"
            }
            Action::Ambiguous => {
                if let Some(d) = &mut self.departure {
                    d.ambiguous = true;
                }
                self.approach = None;
                "ambiguous"
            }
            Action::Eta {
                target,
                current,
                clock_ms,
                departure_ms,
                seconds,
                blocked,
                gps,
            } => {
                let Some(start) = departure_ms.filter(|_| current) else {
                    return "stale";
                };
                if !gps {
                    let Some(seconds) = seconds.filter(|_| !blocked) else {
                        return "blocked";
                    };
                    let deadline =
                        start + seconds * 1000. - (seconds / 60. * 0.4).clamp(0.5, 1.5) * 60_000.;
                    if clock_ms < deadline {
                        effects.wake_at = Some(deadline);
                        return "waiting-for-eta";
                    }
                }
                if let Some(d) = &mut self.departure {
                    d.approaching = true;
                }
                self.approach = Some(target);
                "eta-approach"
            }
            Action::Stop(input) => self.stop(input, at, effects),
            Action::Direction(DirectionInput {
                next,
                timestamp,
                point,
                center,
                loop_line,
                reset,
            }) => {
                let Some((point, center)) = point.zip(center) else {
                    self.direction = None;
                    return "reset";
                };
                if self.before_manual(timestamp, at) {
                    return "manual-correction";
                }
                let distance = point.distance(center);
                let Some(d) = self.direction.as_mut().filter(|d| !reset && d.next == next) else {
                    self.direction = Some(Detection {
                        next,
                        previous: distance,
                        nearest: distance,
                        increases: 0,
                        warning: None,
                    });
                    return "baseline";
                };
                // Ignore small decreases for the counter, but measure the net
                // distance from the nearest point, never sum positive noise.
                let delta = distance - d.previous;
                d.previous = distance;
                if delta > 0. {
                    d.increases += 1;
                } else if delta < -10. {
                    d.increases = 0;
                    d.nearest = distance;
                }
                d.nearest = d.nearest.min(distance);
                if d.increases >= 4 && distance - d.nearest >= 300. && d.warning.is_none() {
                    d.warning = Some(if loop_line {
                        Warning::Loop
                    } else {
                        Warning::Reverse
                    });
                }
                match d.warning {
                    None => "tracking",
                    Some(Warning::Loop) => "loop",
                    Some(Warning::Reverse) => "reverse",
                }
            }
        }
    }
}
