use super::geometry::Point;
use serde::{Deserialize, Serialize};

const HISTORY: usize = 12;
const UNDERGROUND_M: f64 = 1500.;
pub(crate) const BAD_M: f64 = 200.;
const MAX_SPEED: f64 = 100.;
const COARSE_ALPHA: f64 = 0.3;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Fix {
    pub timestamp: Option<f64>,
    #[serde(default)]
    pub now_ms: f64,
    pub ios: bool,
    pub point: Point,
    accuracy: Option<f64>,
    // JSON converts NaN and both infinities to null. Only +Infinity can
    // exceed the delivery limit (or be a coarse previous one-shot fix).
    #[serde(default)]
    positive_infinity: bool,
    max_accuracy: Option<f64>,
    eta_rejected: bool,
}

pub(super) fn outlier(
    accuracy: Option<f64>,
    positive_infinity: bool,
    max_accuracy: Option<f64>,
) -> bool {
    max_accuracy.is_some_and(|limit| positive_infinity || accuracy.is_some_and(|a| a > limit))
}

impl Fix {
    fn good(self) -> bool {
        self.accuracy.is_some_and(|a| (0. ..BAD_M).contains(&a))
    }
    fn coarse(self) -> bool {
        self.accuracy.is_some_and(|a| a > UNDERGROUND_M)
    }
    fn seconds_since(self, previous: Self) -> f64 {
        (self.timestamp.unwrap_or_default() - previous.timestamp.unwrap_or_default()) / 1000.
    }

    fn weight(self, dt: f64, repeated: bool) -> f64 {
        if dt <= 0. || !dt.is_finite() {
            return 1.;
        }
        // Only repeated coarse iOS fixes can shorten the low-accuracy lag.
        let alpha = if repeated && dt >= 1. {
            COARSE_ALPHA
        } else if self.positive_infinity || self.accuracy.is_some_and(|a| a >= BAD_M) {
            return COARSE_ALPHA;
        } else if self.accuracy.is_some_and(|a| a > 0. && a < 50.) {
            0.8
        } else {
            0.6
        };
        dt / (dt + (1. - alpha) / alpha)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Outcome {
    Accepted,
    RejectedAsDuplicate,
    RejectedByAccuracy,
    RejectedByEta,
    RejectedBySpeed,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Filter {
    pub history: Vec<f64>,
    pub skip_smoothing: bool,
    pub outlier: bool,
    underground: bool,
    ios: Reference,
    standard: Reference,
}

fn stable(history: &[f64]) -> bool {
    if history.len() < 4 {
        return false;
    }
    let n = history.len() as f64;
    let mean = history.iter().sum::<f64>() / n;
    if mean <= 0. || mean >= BAD_M {
        return false;
    }
    let variance = history.iter().map(|a| (a - mean).powi(2)).sum::<f64>() / n;
    variance.sqrt() / mean < 0.5
}

impl Filter {
    pub fn update(&mut self, fix: Fix) -> Result<Point, Outcome> {
        self.outlier = outlier(fix.accuracy, fix.positive_infinity, fix.max_accuracy);
        if self.outlier {
            return Err(Outcome::RejectedByAccuracy);
        }
        if let Some(a) = fix.accuracy.filter(|a| *a >= 0.) {
            if self.history.len() == HISTORY {
                self.history.remove(0);
            }
            self.history.push(a);
        }
        let was = self.underground;
        self.underground =
            (was || self.history.iter().any(|a| *a >= UNDERGROUND_M)) && !stable(&self.history);
        self.skip_smoothing = self.underground && !(fix.ios && fix.coarse());
        let reference = if fix.ios {
            &mut self.ios
        } else {
            &mut self.standard
        };
        if self.underground && !was {
            reference.pending = true;
            reference.candidate = None;
        }
        // ETA is still evaluated once in TS. It advances accuracy history,
        // but must never seed a recovery or replace the raw speed reference.
        if fix.eta_rejected {
            reference.candidate = None;
            return Err(Outcome::RejectedByEta);
        }
        if self.skip_smoothing {
            reference.candidate = fix.good().then_some(fix);
            if fix.ios {
                reference.resync(fix);
            }
            return Ok(fix.point);
        }
        if reference.pending && !self.underground {
            return reference.recover(fix);
        }
        if !fix.good() {
            reference.candidate = None;
        }
        reference.smooth(fix)
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Reference {
    // Speed uses raw-to-raw displacement, EMA uses the previous output.
    previous: Option<(Fix, Point)>,
    rejections: u8,
    pending: bool,
    candidate: Option<Fix>,
}

impl Reference {
    fn resync(&mut self, fix: Fix) -> Point {
        self.previous = Some((fix, fix.point));
        self.rejections = 0;
        fix.point
    }

    fn recover(&mut self, fix: Fix) -> Result<Point, Outcome> {
        if !fix.good() {
            return Err(Outcome::RejectedByAccuracy);
        }
        // A jump must not displace a trusted candidate, even after five
        // rejections. Only a clock rollback can restart this pair.
        if let Some(candidate) = self.candidate
            && fix.seconds_since(candidate) > 0.
        {
            if candidate.point.distance(fix.point) / fix.seconds_since(candidate) <= MAX_SPEED {
                self.pending = false;
                self.candidate = None;
                return Ok(self.resync(fix));
            }
        } else {
            self.candidate = Some(fix);
        }
        Err(Outcome::RejectedBySpeed)
    }

    fn smooth(&mut self, fix: Fix) -> Result<Point, Outcome> {
        let Some((raw, filtered)) = self.previous else {
            return Ok(self.resync(fix));
        };
        if fix.ios && fix.good() && (raw.coarse() || raw.positive_infinity) {
            return Ok(self.resync(fix));
        }
        let dt = fix.seconds_since(raw);
        let distance = raw.point.distance(fix.point);
        if dt > 0. && distance / dt > MAX_SPEED {
            self.rejections += 1;
            if self.rejections >= 5 {
                return Ok(self.resync(fix));
            }
            return Err(Outcome::RejectedBySpeed);
        }
        // A stale reference is still valid for the speed check above.
        if dt >= 30. {
            return Ok(self.resync(fix));
        }
        self.rejections = 0;
        let repeated = fix.ios && fix.coarse() && raw.coarse() && distance <= 1.;
        let alpha = fix.weight(dt, repeated);
        let point = Point {
            latitude: alpha * fix.point.latitude + (1. - alpha) * filtered.latitude,
            longitude: alpha * fix.point.longitude + (1. - alpha) * filtered.longitude,
        };
        self.previous = Some((fix, point));
        Ok(point)
    }
}
