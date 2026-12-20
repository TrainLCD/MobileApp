//! Geometry and timetable evidence needed before the single commit in the
//! station updater. These reads cannot consume a visit or a notification.
use super::{Deserialize, FRESH_MS, Fix, Point, Serialize};

use crate::gps::{
    BAD_M,
    geometry::{MAX_ARRIVAL, MAX_BONUS, MIN_ARRIVAL, accuracy_bonus},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NearestStop {
    point: Point,
    stops: Vec<Point>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Approach {
    point: Point,
    nearest: Point,
    following: Option<Point>,
    following_is_origin: bool,
    has_successor: bool,
    nearest_behind: bool,
    following_behind: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    content = "data",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Query {
    NearestStop(NearestStop),
    Approach(Approach),
    Passed {
        point: Point,
        accuracy: Option<f64>,
        sections: Vec<Option<Point>>,
    },
    Coverage {
        point: Point,
        accuracy: f64,
        stations: Vec<Option<Point>>,
    },
    Progress(Progress),
    StopFix(StopFix),
    VisitFix(Box<VisitFix>),
    Recovery(Recovery),
    RecoveryScan {
        point: Point,
        platforms: Vec<RecoveryPlatform>,
    },
    Rollback(Rollback),
}

#[derive(Serialize)]
struct Platform {
    index: usize,
    distance: f64,
}

fn json(value: impl Serialize) -> Result<String, String> {
    serde_json::to_string(&value).map_err(|e| e.to_string())
}

impl Query {
    pub(crate) fn answer(self) -> Result<String, String> {
        match self {
            Self::NearestStop(NearestStop { point, stops }) => {
                // Like findNearest, use the first stop on metre-rounded ties.
                // No preference for the departed station or a passing platform.
                let index = stops
                    .into_iter()
                    .map(|s| point.distance(s))
                    .enumerate()
                    .min_by(|a, b| a.1.total_cmp(&b.1))
                    .map_or(-1, |(i, _)| i as i64);
                json(index)
            }
            Self::Approach(Approach {
                point,
                nearest,
                following,
                following_is_origin,
                has_successor,
                nearest_behind,
                following_behind,
            }) => {
                // The nearest search uses spherical metres. Advancing to
                // the next scheduled stop uses the ellipsoidal distances.
                let advance = following.is_some_and(|next| {
                    point
                        .precise(next)
                        .zip(nearest.precise(next))
                        .is_some_and(|(a, b)| a < b)
                });
                json(if advance {
                    if following_behind || (following_is_origin && has_successor) {
                        "successor"
                    } else {
                        "following"
                    }
                } else if nearest_behind {
                    "successor"
                } else {
                    "nearest"
                })
            }
            Self::Passed {
                point,
                accuracy,
                sections,
            } => json(passed(point, accuracy, &sections)),
            Self::Coverage {
                point,
                accuracy,
                stations,
            } => {
                let mut covered = Vec::new();
                for (index, station) in stations.into_iter().enumerate() {
                    let Some(center) = station else {
                        return json(None::<Platform>);
                    };
                    let distance = point.distance(center);
                    if distance <= accuracy {
                        covered.push(Platform { index, distance });
                    }
                }
                json(covered)
            }
            Self::Progress(progress) => json(progress.evaluate()),
            Self::StopFix(stop) => json(stop.evaluate()),
            Self::VisitFix(fix) => json(fix.evaluate()),
            Self::Recovery(recovery) => json(recovery.evaluate()),
            Self::RecoveryScan { point, platforms } => json(recovery_distances(point, &platforms)),
            Self::Rollback(guard) => json(guard.evaluate()),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RecoveryPlatform {
    center: Option<Point>,
    current: bool,
    recovered: bool,
}

#[derive(Default, Serialize)]
struct RecoveryDistances {
    nearest: Vec<usize>,
    current: Option<f64>,
    recovered: Option<f64>,
}

fn recovery_distances(point: Point, platforms: &[RecoveryPlatform]) -> RecoveryDistances {
    let mut result = RecoveryDistances::default();
    let mut best = f64::INFINITY;
    for (index, platform) in platforms.iter().enumerate() {
        let Some(center) = platform.center else {
            continue;
        };
        let d = point.distance(center);
        if platform.current {
            result.current = Some(result.current.map_or(d, |last| last.min(d)));
        }
        if platform.recovered {
            result.recovered = Some(result.recovered.map_or(d, |last| last.min(d)));
        }
        if d < best {
            best = d;
            result.nearest.clear();
        }
        if d == best {
            result.nearest.push(index);
        }
    }
    result
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    index: i64,
    next: bool,
    current: bool,
    recovered: bool,
    scheduled_return: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Rollback {
    accuracy: Option<f64>,
    current_distance: Option<f64>,
    recovered_distance: Option<f64>,
    current_index: i64,
    recovered_index: i64,
    candidates: Vec<Candidate>,
}

impl Rollback {
    fn evaluate(&self) -> bool {
        // Unknown accuracy or missing coordinates cannot exclude a stop.
        let covers = |distance: Option<f64>| {
            !self
                .accuracy
                .zip(distance)
                .is_some_and(|(a, d)| a > 0. && d > a)
        };
        self.candidates.iter().any(|s| {
            !s.next
                && s.index >= 0
                && !s.scheduled_return
                && ((!s.recovered
                    && s.index < self.recovered_index
                    && covers(self.recovered_distance))
                    || (!s.current
                        && s.index < self.current_index
                        && covers(self.current_distance)))
        })
    }
}

#[derive(Deserialize)]
pub(crate) struct StopFix {
    early: bool,
    fix: Fix,
    departure: f64,
    now: f64,
    target: Option<Point>,
    others: Vec<Option<Point>>,
}

impl StopFix {
    fn evaluate(&self) -> bool {
        let (Some(center), Some(target), Some(time), Some(accuracy)) = (
            self.fix.point,
            self.target,
            self.fix.timestamp,
            self.fix.accuracy,
        ) else {
            return false;
        };
        if accuracy <= 0. || time <= self.departure || self.now - time > FRESH_MS {
            return false;
        }
        let distance = center.distance(target);
        let matches = if self.early {
            time <= self.now && distance + accuracy < MIN_ARRIVAL
        } else {
            (MIN_ARRIVAL..BAD_M).contains(&accuracy)
                && distance > MIN_ARRIVAL
                && distance <= MIN_ARRIVAL + accuracy
        };
        let limit = MAX_ARRIVAL + accuracy + accuracy_bonus(accuracy);
        matches
            && self
                .others
                .iter()
                .all(|s| s.is_some_and(|p| center.distance(p) > limit))
    }
}

// The slice starts at the current position and ends at the next scheduled
// stop. Missing endpoints do not create a shortcut across a section.
fn passed(point: Point, accuracy: Option<f64>, sections: &[Option<Point>]) -> i64 {
    let mut best = None;
    let mut excess = f64::INFINITY;
    let mut previous: Option<(Point, f64)> = None;
    for (i, station) in sections.iter().enumerate() {
        let current = station.map(|s| (s, point.distance(s)));
        if let Some(((a, from), (b, to))) = previous.zip(current) {
            let length = a.distance(b);
            let error = from + to - length;
            if error < excess {
                excess = error;
                best = Some((i - 1, from, to, length));
            }
        }
        previous = current;
    }
    let uncertainty = accuracy.unwrap_or(0.).max(0.);
    if let Some((i, from, to, length)) = best
        && i > 0
        && from - uncertainty >= MAX_ARRIVAL + MAX_BONUS
        && to + uncertainty < length
    {
        return i as i64;
    }
    -1
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Recovery {
    accuracy: f64,
    target_distance: Option<f64>,
    platform_distance: Option<f64>,
    target_arrival_ms: Option<f64>,
    remaining_ms: Option<f64>,
    timestamp: f64,
    unique_forward_visit: bool,
    next_visit: bool,
}
impl Recovery {
    fn evaluate(&self) -> &'static str {
        if !self.unique_forward_visit {
            return "hold";
        }
        let Some(target) = self.target_distance else {
            return "use-gps";
        };
        let bonus = accuracy_bonus(self.accuracy);
        // The new platform must be inside even the smallest arrival circle,
        // and the old target outside even the largest (#7617).
        if self.next_visit
            && target > MAX_ARRIVAL + bonus
            && self
                .platform_distance
                .is_some_and(|d| d < MIN_ARRIVAL + bonus)
            && self
                .target_arrival_ms
                .zip(self.remaining_ms)
                .is_some_and(|(t, dt)| dt > 0. && self.timestamp >= t + dt)
        {
            "recover"
        } else {
            "hold"
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    Manual,
    Gps,
    Imu,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VisitFix {
    now: f64,
    fix: Fix,
    source: Source,
    observed: f64,
    superseded: bool,
    next: Option<Point>,
    behind: bool,
    nearest: Option<Point>,
    current: Option<Point>,
    reference: Option<Fix>,
    threshold: f64,
    previous_candidate: bool,
    previous_time: Option<f64>,
    confirmed: bool,
}

impl VisitFix {
    fn identifies(&self, fix: &Fix, radius: f64) -> bool {
        let Some((center, current)) = self.nearest.zip(self.current) else {
            return false;
        };
        fix.point.zip(fix.accuracy).is_some_and(|(p, a)| {
            a >= 0. && p.distance(center) <= radius && p.distance(current) > a
        })
    }
    fn evaluate(&self) -> &'static str {
        let timestamp = self.fix.timestamp.unwrap_or(f64::NAN);
        if self.superseded {
            return "held";
        }
        // The bridge may reuse only this kind of hold while the visit,
        // timestamp and source match and the wall clock moves forward.
        if self.observed <= self.now
            && (timestamp < self.observed
                || (matches!(self.source, Source::Imu) && timestamp == self.observed))
        {
            return "before-visit";
        }
        if let Some((p, next)) = self.fix.point.zip(self.next)
            && self.fix.accuracy.is_some_and(|a| p.distance(next) <= a)
        {
            return "held";
        }
        if !self.behind {
            return "usable";
        }
        let accuracy = self.fix.accuracy.unwrap_or(0.);
        let radius = self.threshold + accuracy_bonus(accuracy);
        let independent = !matches!(self.source, Source::Gps);
        if independent
            && let Some(previous) = &self.reference
            && self.identifies(previous, radius)
            && previous
                .point
                .zip(self.fix.point)
                .is_some_and(|(p, q)| p.distance(q) <= previous.accuracy.unwrap_or(0.) + accuracy)
        {
            return "held";
        }
        if !(0. ..=FRESH_MS).contains(&(self.now - timestamp))
            || !self.identifies(
                &self.fix,
                if independent {
                    self.threshold - accuracy
                } else {
                    radius
                },
            )
        {
            return "held";
        }
        if self.previous_candidate
            && (self.previous_time.is_some_and(|t| t < timestamp) || self.confirmed)
        {
            "corrected"
        } else {
            "candidate"
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    now: f64,
    fix: Option<Fix>,
    origin: Option<Point>,
    target: Option<Point>,
    ambiguous_at: Option<f64>,
    competing: bool,
    arrived_at: Option<f64>,
    departure_at: Option<f64>,
    target_at: Option<f64>,
    uses_eta: bool,
}

impl Progress {
    fn evaluate(&self) -> &'static str {
        let fix = self.fix.as_ref();
        let timestamp = fix.and_then(|f| f.timestamp);
        let accuracy = fix.and_then(|f| f.accuracy).filter(|a| *a > 0.);
        let covers = |center| {
            fix.and_then(|f| f.point)
                .zip(center)
                .zip(accuracy)
                .is_some_and(|((p, c), a)| p.distance(c) <= a)
        };
        if let Some(ambiguous) = self.ambiguous_at
            && (timestamp
                .is_none_or(|t| t <= ambiguous || !(0. ..=FRESH_MS).contains(&(self.now - t)))
                || (self.competing && accuracy.is_some_and(|a| a < BAD_M) && covers(self.target)))
        {
            return "hold";
        }
        if covers(self.origin) && covers(self.target) {
            return "hold";
        }
        if self
            .arrived_at
            .is_some_and(|at| timestamp.is_none_or(|t| t <= at))
        {
            return "hold";
        }
        if !self.uses_eta {
            return "use-gps";
        }
        let Some((timestamp, accuracy)) = timestamp.zip(accuracy) else {
            return "hold";
        };
        if self.departure_at.is_some_and(|at| timestamp <= at) {
            return "hold";
        }
        if accuracy < BAD_M {
            return "use-gps";
        }
        if self.arrived_at.is_some() {
            "after-arrival"
        } else if self.target_at.is_some_and(|at| timestamp >= at) {
            "overdue"
        } else {
            "target-only"
        }
    }
}
