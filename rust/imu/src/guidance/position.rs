use super::{
    Arrival, Deserialize, Effects, FRESH_MS, Fix, History, Notice, Outside, Point, STOP_SPEED,
    Stop, Warning,
};
const MOVING_SPEED: f64 = 5.;
const GRACE_MS: f64 = 15_000.;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    pub(super) fix: Option<Fix>,
    pub(super) receipt_ms: f64,
    pub(super) heartbeat: bool,
    pub(super) auto: bool,
    pub(super) station: Option<Stop>,
    pub(super) center: Option<Point>,
    pub(super) rail: bool,
    pub(super) pass: bool,
    pub(super) recovery: bool,
    pub(super) recovered_platform: bool,
    pub(super) imu_same_stop: bool,
    pub(super) visit_key: Option<String>,
    pub(super) visit_time: Option<f64>,
    pub(super) radius: f64,
    pub(super) approach_radius: f64,
    pub(super) approach: Option<Stop>,
    pub(super) approach_point: Option<Point>,
    pub(super) passed: Option<Stop>,
    pub(super) held: Option<HoldReason>,
    pub(super) eta_target_matches: bool,
    pub(super) eta_start: Option<f64>,
    pub(super) guidance: Guidance,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Guidance {
    pub(super) can_go_forward: bool,
    pub(super) awaiting_eta: bool,
    #[serde(default)]
    pub(super) skipped_fix: bool,
    pub(super) eta_approach: Option<Stop>,
    pub(super) imu_arrival: Option<Stop>,
    pub(super) targets: Vec<i64>,
    pub(super) next: Option<Stop>,
    pub(super) warning: Option<Warning>,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum HoldReason {
    ImuHold,
    VisitHold,
    Superseded,
    ManualCorrection,
    StaleFix,
}

impl History {
    pub(super) fn before_manual(&self, timestamp: Option<f64>, at: f64) -> bool {
        self.manual_at
            .zip(timestamp)
            .is_some_and(|(manual, t)| manual <= at && t < manual)
    }

    pub(super) fn position(
        &mut self,
        input: Observation,
        at: f64,
        clock: bool,
        effects: &mut Effects,
    ) -> &'static str {
        let reason = self.classify(&input, at, clock, effects);
        self.notify(&input, at, effects);
        reason
    }

    fn notify(&mut self, input: &Observation, at: f64, effects: &mut Effects) {
        let g = &input.guidance;
        let gps = g.can_go_forward && effects.accept_fix;
        // Keep normal paired notices for the same stop. A dwell must not
        // consume the next stop's approach, or replay a missed approach.
        let dwelling = input.rail && !input.pass && self.arrived;
        let approach = g.eta_approach.or(input.approach.filter(|s| {
            gps && effects.near
                && !g.awaiting_eta
                && (!dwelling
                    || (!g.skipped_fix
                        && input.station == Some(*s)
                        && self.notified.arrival != s.id))
        }));
        let arrival = g
            .imu_arrival
            .or(input.station.filter(|_| gps && self.arrived));
        let sent = &mut self.notified;
        if sent.wrong != g.next.and_then(|s| s.id) {
            sent.wrong = None;
        }
        for (kind, stop, last) in [
            ("approach", approach, &mut sent.approach),
            ("arrival", arrival, &mut sent.arrival),
        ] {
            if let Some(station) = stop
                && let Some(id) = station.id
                && g.targets.contains(&id)
                && *last != station.id
            {
                effects.notices.push(Notice { kind, station, at });
                *last = station.id;
            }
        }
        if let Some(w) = g.warning
            && let Some(station) = g.next
            && station.id.is_some()
            && self
                .direction
                .as_ref()
                .is_some_and(|d| d.next == station.id && d.warning == Some(w))
            && sent.wrong != station.id
        {
            let kind = match w {
                Warning::Loop => "loop",
                Warning::Reverse => "reverse",
            };
            effects.notices.push(Notice { kind, station, at });
            sent.wrong = station.id;
        }
    }

    fn classify(
        &mut self,
        input: &Observation,
        at: f64,
        clock: bool,
        effects: &mut Effects,
    ) -> &'static str {
        if let Some(hold) = &input.held {
            return match hold {
                HoldReason::ImuHold => "imu-hold",
                HoldReason::VisitHold => "visit-hold",
                HoldReason::Superseded => "superseded",
                HoldReason::ManualCorrection => "manual-correction",
                HoldReason::StaleFix => "stale-fix",
            };
        }
        if !input.auto && self.before_manual(input.fix.as_ref().and_then(|f| f.timestamp), at) {
            return "manual-correction";
        }
        effects.accept_fix = true;
        let point = input.fix.as_ref().and_then(|f| f.point);
        effects.near = point
            .zip(input.approach_point)
            .is_some_and(|(p, c)| p.within(c, input.approach_radius));
        let Some(station) = input.station else {
            return "no-station";
        };
        let (arrived, reason) = self.arrival(input, station, at, clock, effects);
        if !arrived {
            self.last_arrival = None;
        }
        self.arrived = arrived;
        self.approach = input
            .approach
            .filter(|_| !arrived && !input.pass && effects.near);
        effects.mark_eta = self.approach.is_some()
            && input.eta_target_matches
            && input
                .fix
                .as_ref()
                .and_then(|f| f.timestamp)
                .zip(input.eta_start)
                .is_some_and(|(t, start)| t > start && at - t <= FRESH_MS);
        if arrived {
            self.position = Some(station);
            if input.recovery && !input.pass {
                return "gps-recovery";
            }
        } else if let Some(passed) = input.passed {
            self.position = Some(passed);
            return "passed";
        }
        if self.approach.is_some() && reason == "outside" {
            "approaching"
        } else {
            reason
        }
    }

    fn arrival(
        &mut self,
        input: &Observation,
        station: Stop,
        at: f64,
        clock: bool,
        effects: &mut Effects,
    ) -> (bool, &'static str) {
        let previous = self.outside.take();
        let Some(fix) = &input.fix else {
            return (true, "missing-coordinates");
        };
        let Some((point, center)) = fix.point.zip(input.center) else {
            return (true, "missing-coordinates");
        };
        let last = self.last_arrival;
        if last.is_some_and(|a| at - a.at < GRACE_MS && station.id == a.id) {
            return (true, "grace");
        }
        let within = point.within(center, input.radius);
        if input.rail && !input.pass {
            // An expired high-speed observation is still not a stopping
            // position. Keep the normal freshness rule for departures.
            let speed = if within
                && !input.auto
                && fix.speed.is_some_and(|v| v >= MOVING_SPEED)
                && fix.timestamp.is_some_and(|t| t <= at)
            {
                fix.speed
            } else {
                fix.speed_at(if within && input.heartbeat {
                    input.receipt_ms
                } else {
                    at
                })
            };
            let distance = if within { 0. } else { point.distance(center) };
            let overlaps = !within
                && input.imu_same_stop
                && speed.is_none_or(|v| v <= STOP_SPEED)
                && fix
                    .accuracy
                    .is_some_and(|a| a > 0. && distance <= input.radius + a);
            if overlaps
                && input
                    .visit_time
                    .is_some_and(|t| (0. ..GRACE_MS).contains(&(at - t)))
            {
                return (true, "imu-grace");
            }
            let same = last.is_some_and(|a| a.id.is_some() && a.id == station.id)
                || (within && input.imu_same_stop)
                || overlaps;
            if within
                && !same
                && let Some(speed) = speed.filter(|s| *s > STOP_SPEED)
            {
                // A moving train must not arrive merely because delivery stops.
                if input.heartbeat
                    && speed < MOVING_SPEED
                    && let Some(timestamp) = fix.timestamp
                {
                    let deadline = (timestamp + FRESH_MS).floor() + 1.;
                    if !input.auto && clock && at >= deadline {
                        self.last_arrival = Some(Arrival { id: station.id, at });
                        return (true, "speed-expired");
                    }
                    effects.wake_at = (!input.auto).then_some(deadline);
                    return (false, "waiting-for-speed-expiry");
                }
                return (false, "moving");
            }
            if !within && same && !input.recovered_platform {
                if let Some(speed) = speed {
                    return if speed <= STOP_SPEED {
                        (true, "stationary")
                    } else {
                        (false, "departed")
                    };
                }
                let Some(timestamp) = fix
                    .timestamp
                    .filter(|t| (0. ..=FRESH_MS).contains(&(at - t)))
                else {
                    return (true, "delayed");
                };
                let key = input.visit_key.clone().unwrap_or_else(|| {
                    format!(
                        "gps:{}:{}",
                        station.id.map(|i| i.to_string()).unwrap_or_default(),
                        last.map_or(0., |a| a.at)
                    )
                });
                if let Some(prev) = previous.filter(|p| p.key == key) {
                    if timestamp <= prev.timestamp {
                        self.outside = Some(prev);
                        return (true, "outside-once");
                    }
                    if distance > prev.distance {
                        return (false, "outside");
                    }
                }
                self.outside = Some(Outside {
                    key,
                    timestamp,
                    distance,
                });
                return (true, "outside-once");
            }
        }
        if within {
            self.last_arrival = Some(Arrival { id: station.id, at });
            (true, "arrived")
        } else {
            (false, "outside")
        }
    }
}
