//! Scalar updates from rideGuidance/update.ts. Decode the whole input before
//! touching the live session, then use exactly the same transition as JSON.
//! NaN denotes a missing scalar. IDs and epochs must be exact JS integers.
use super::position::{Guidance, HoldReason, Observation};
use super::{
    Action, DirectionInput, Fix, History, Input, Point, Route, Source, Stop, StringDirection,
    VisitInput, Warning,
};

struct Fields<'a>(&'a [f64]);

fn integer(v: f64) -> Option<i64> {
    (v.fract() == 0. && v.abs() <= 9_007_199_254_740_991.).then_some(v as i64)
}

impl Fields<'_> {
    fn take(&mut self) -> Option<f64> {
        let (value, rest) = self.0.split_first()?;
        self.0 = rest;
        Some(*value)
    }

    fn flag(&mut self) -> Option<bool> {
        match self.take()? {
            0. => Some(false),
            1. => Some(true),
            _ => None,
        }
    }

    fn required(&mut self) -> Option<f64> {
        self.take().filter(|v| v.is_finite())
    }

    fn count(&mut self) -> Option<u64> {
        integer(self.take()?)?.try_into().ok()
    }

    // The outer Option means the input is valid. The inner one represents
    // an explicitly absent value, including for an unknown station slot.
    fn number(&mut self) -> Option<Option<f64>> {
        let value = self.take()?;
        (!value.is_infinite()).then_some(value.is_finite().then_some(value))
    }

    fn id(&mut self) -> Option<Option<i64>> {
        Some(match self.number()? {
            Some(n) => Some(integer(n)?),
            None => None,
        })
    }

    fn point(&mut self) -> Option<Option<Point>> {
        match (self.number()?, self.number()?) {
            (Some(latitude), Some(longitude)) => Some(Some(Point {
                latitude,
                longitude,
            })),
            (None, None) => Some(None),
            _ => None,
        }
    }

    fn station(&mut self) -> Option<Stop> {
        Some(Stop {
            id: self.id()?,
            index: match self.id()? {
                Some(i) => Some(i.try_into().ok()?),
                None => None,
            },
        })
    }

    fn stop(&mut self) -> Option<Option<Stop>> {
        let exists = self.flag()?;
        let stop = self.station()?;
        if !exists && (stop.id.is_some() || stop.index.is_some()) {
            return None;
        }
        Some(exists.then_some(stop))
    }

    fn fix(&mut self) -> Option<Option<Fix>> {
        let exists = self.flag()?;
        let fix = Fix {
            point: self.point()?,
            timestamp: self.number()?,
            accuracy: self.number()?,
            speed: self.number()?,
        };
        if !exists
            && (fix.point.is_some()
                || fix.timestamp.is_some()
                || fix.accuracy.is_some()
                || fix.speed.is_some())
        {
            return None;
        }
        Some(exists.then_some(fix))
    }

    fn targets(&mut self) -> Option<Vec<i64>> {
        if self.count()? != self.0.len() as u64 {
            return None;
        }
        let ids = std::mem::take(&mut self.0);
        ids.iter().copied().map(integer).collect()
    }

    fn position(&mut self, key: Option<&str>) -> Option<Observation> {
        Some(Observation {
            fix: self.fix()?,
            receipt_ms: self.required()?,
            heartbeat: self.flag()?,
            auto: self.flag()?,
            station: self.stop()?,
            center: self.point()?,
            rail: self.flag()?,
            pass: self.flag()?,
            recovery: self.flag()?,
            recovered_platform: self.flag()?,
            imu_same_stop: self.flag()?,
            visit_key: key.map(str::to_owned),
            visit_time: self.number()?,
            radius: self.required()?,
            approach_radius: self.required()?,
            approach: self.stop()?,
            approach_point: self.point()?,
            passed: self.stop()?,
            held: match self.take()? {
                0. => None,
                1. => Some(HoldReason::ImuHold),
                2. => Some(HoldReason::VisitHold),
                3. => Some(HoldReason::Superseded),
                4. => Some(HoldReason::ManualCorrection),
                5. => Some(HoldReason::StaleFix),
                _ => return None,
            },
            eta_target_matches: self.flag()?,
            eta_start: self.number()?,
            guidance: Guidance {
                can_go_forward: self.flag()?,
                awaiting_eta: self.flag()?,
                skipped_fix: self.flag()?,
                eta_approach: self.stop()?,
                imu_arrival: self.stop()?,
                next: self.stop()?,
                warning: match self.take()? {
                    0. => None,
                    1. => Some(Warning::Loop),
                    2. => Some(Warning::Reverse),
                    _ => return None,
                },
                targets: self.targets()?,
            },
        })
    }

    fn parse(mut self, op: &str, text: Option<&str>) -> Option<Input> {
        let epoch = self.count()?;
        let at = self.required()?;
        let base = Some(self.count()?);
        let action = match op {
            "fix" => Action::Fix(self.position(text)?),
            "clock" => Action::Clock(self.position(text)?),
            "route" => Action::Route {
                route: Route {
                    direction: match text {
                        None => None,
                        Some("INBOUND") => Some(StringDirection::Inbound),
                        Some("OUTBOUND") => Some(StringDirection::Outbound),
                        _ => return None,
                    },
                    bound: self.stop()?,
                    train_type: self.id()?,
                    train_group: self.id()?,
                },
                position: self.stop()?,
                arrived: self.flag()?,
            },
            "manual" if text.is_none() => Action::Manual {
                observed_at: self.number()?,
                position: self.station()?,
                arrived: self.flag()?,
            },
            "visit" => Action::Visit(VisitInput {
                source: match text? {
                    "imu" => Source::Imu,
                    "gps" => Source::Gps,
                    "gps-correction" => Source::GpsCorrection,
                    _ => return None,
                },
                station: self.station()?,
                origin: self.stop()?,
                timestamp: self.required()?,
                same_visit: self.flag()?,
                arrived: self.flag()?,
            }),
            "departure" if text.is_none() => Action::Departure {
                origin: self.stop()?,
                target: self.stop()?,
                speed: self.number()?,
                active: self.flag()?,
                arrived: self.flag()?,
                observed_at: self.number()?,
                eligible: self.flag()?,
                previous: self.flag()?,
                same_schedule: self.flag()?,
            },
            "eta" if text.is_none() => Action::Eta {
                target: self.station()?,
                current: self.flag()?,
                clock_ms: self.required()?,
                departure_ms: self.number()?,
                seconds: self.number()?,
                blocked: self.flag()?,
                gps: self.flag()?,
            },
            "clearDeparture" if text.is_none() => Action::ClearDeparture,
            "restart" if text.is_none() => Action::Restart,
            "ambiguous" if text.is_none() => Action::Ambiguous,
            "end" if text.is_none() => Action::End,
            "direction" if text.is_none() => Action::Direction(DirectionInput {
                next: self.id()?,
                timestamp: self.number()?,
                point: self.point()?,
                center: self.point()?,
                reset: self.flag()?,
                loop_line: self.flag()?,
            }),
            _ => return None,
        };
        self.0.is_empty().then_some(Input {
            epoch,
            at,
            base,
            action,
        })
    }
}

pub(crate) fn send(
    state: &mut Option<Box<History>>,
    op: &str,
    text: Option<&str>,
    fields: &[f64],
) -> Result<String, String> {
    let input = Fields(fields)
        .parse(op, text)
        .ok_or("invalid ride update")?;
    state.get_or_insert_with(Box::default).send(input)
}
