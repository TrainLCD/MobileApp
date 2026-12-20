//! Match geolib's two distinct metre-rounded distance functions. The spherical
//! distance determines ties and speed, the ellipsoidal one sets the radii.
use serde::{Deserialize, Serialize};

const A: f64 = 6_378_137.;
const B: f64 = 6_356_752.314_245;
const F: f64 = 1. / 298.257_223_563;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Debug)]
pub(crate) struct Point {
    pub latitude: f64,
    pub longitude: f64,
}

impl Point {
    fn metres(self, to: Self) -> f64 {
        let lat = self.latitude.to_radians();
        let other = to.latitude.to_radians();
        let delta = (self.longitude - to.longitude).to_radians();
        let dot = other.sin() * lat.sin() + other.cos() * lat.cos() * delta.cos();
        dot.clamp(-1., 1.).acos() * A
    }

    pub fn distance(self, to: Self) -> f64 {
        self.metres(to).round()
    }

    // isPointWithinRadius uses centimetres and an open boundary.
    pub fn within(self, to: Self, radius: f64) -> bool {
        (self.metres(to) / 0.01).round() * 0.01 < radius
    }

    // Vincenty's inverse formula. As in getPreciseDistance, a non-converging
    // pair (near antipodes) takes the same fallback as a missing endpoint.
    pub(crate) fn precise(self, to: Self) -> Option<f64> {
        let reduced = |lat: f64| ((1. - F) * lat.to_radians().tan()).atan();
        let (s1, c1) = reduced(self.latitude).sin_cos();
        let (s2, c2) = reduced(to.latitude).sin_cos();
        let l = (to.longitude - self.longitude).to_radians();
        let mut lambda = l;
        for _ in 0..100 {
            let (sin, cos) = lambda.sin_cos();
            let x = c2 * sin;
            let y = c1 * s2 - s1 * c2 * cos;
            let sin_sigma = (x * x + y * y).sqrt();
            if sin_sigma == 0. {
                return Some(0.);
            }
            let cos_sigma = s1 * s2 + c1 * c2 * cos;
            let sigma = sin_sigma.atan2(cos_sigma);
            let alpha_sin = c1 * c2 * sin / sin_sigma;
            let q = 1. - alpha_sin * alpha_sin;
            let m = if q == 0. {
                0.
            } else {
                cos_sigma - 2. * s1 * s2 / q
            };
            let c = F / 16. * q * (4. + F * (4. - 3. * q));
            let previous = lambda;
            let twice = -1. + 2. * m * m;
            lambda = l
                + (1. - c) * F * alpha_sin * (sigma + c * sin_sigma * (m + c * cos_sigma * twice));
            if (lambda - previous).abs() <= 1e-12 {
                let u = q * (A * A - B * B) / (B * B);
                let a = 1. + u / 16384. * (4096. + u * (-768. + u * (320. - 175. * u)));
                let b = u / 1024. * (256. + u * (-128. + u * (74. - 47. * u)));
                let correction = b
                    * sin_sigma
                    * (m + b / 4.
                        * (cos_sigma * twice
                            - b / 6.
                                * m
                                * (-3. + 4. * sin_sigma * sin_sigma)
                                * (-3. + 4. * m * m)));
                return Some((B * a * (sigma - correction)).round());
            }
        }
        None
    }
}

#[derive(Deserialize, Clone, Copy)]
pub(crate) struct Station {
    id: Option<i64>,
    point: Option<Point>,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) struct Choice {
    id: Option<i64>,
    route_index: Option<usize>,
}

#[derive(Deserialize)]
pub(crate) struct Preferred {
    station: Station,
    #[serde(rename = "routeIndex")]
    route_index: Option<usize>,
}

pub(super) fn nearest(
    route: &[Station],
    point: Option<Point>,
    current: Option<Preferred>,
    next: Option<Preferred>,
) -> Option<Choice> {
    let point = point?;
    // Keep the first occurrence on rounded ties. Preference only applies to
    // identical coordinates, not other stations at the same distance.
    let mut best = None;
    let mut min = f64::INFINITY;
    for (index, station) in route.iter().enumerate() {
        let Some(coords) = station.point else {
            continue;
        };
        let distance = point.distance(coords);
        if distance < min {
            min = distance;
            best = Some((index, station));
        }
    }
    let (index, station) = best?;
    for candidate in [current, next].into_iter().flatten() {
        if candidate.station.point == station.point {
            return Some(Choice {
                id: candidate.station.id,
                route_index: candidate.route_index,
            });
        }
    }
    Some(Choice {
        id: station.id,
        route_index: Some(index),
    })
}

pub(crate) const MIN_ARRIVAL: f64 = 75.;
pub(crate) const MAX_ARRIVAL: f64 = 200.;
const MAX_APPROACH: f64 = 2000.;
pub(crate) const MAX_BONUS: f64 = 150.;

pub(crate) fn accuracy_bonus(accuracy: f64) -> f64 {
    (accuracy * 0.5).clamp(0., MAX_BONUS)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Radii {
    arrived_threshold: f64,
    approaching_threshold: f64,
}

impl Radii {
    pub fn between(current: Option<Point>, next: Option<Point>) -> Self {
        let distance = current
            .zip(next)
            .and_then(|(a, b)| a.precise(b))
            .filter(|d| *d > 0.);
        Self {
            arrived_threshold: distance
                .map_or(MAX_ARRIVAL, |d| (d / 4.).clamp(MIN_ARRIVAL, MAX_ARRIVAL)),
            approaching_threshold: distance
                .map_or(MAX_APPROACH, |d| (d / 2.).clamp(200., MAX_APPROACH)),
        }
    }

    pub fn effective(self, accuracy: Option<f64>, target_speed: Option<f64>) -> Self {
        let accuracy = accuracy.filter(|a| *a > 0.).unwrap_or(0.);
        let bonus = accuracy_bonus(accuracy);
        let fast = target_speed.is_some_and(|v| v >= 9.) && accuracy > 0. && accuracy < MIN_ARRIVAL;
        Self {
            arrived_threshold: if fast {
                self.arrived_threshold.min(MIN_ARRIVAL)
            } else {
                self.arrived_threshold
            } + bonus,
            approaching_threshold: self.approaching_threshold + bonus,
        }
    }
}
