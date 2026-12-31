use super::*;

enum Node {
    Split(u8, f64, u16),
    Leaf(f64),
}
struct Forest(&'static [&'static [Node]]);
include!(concat!(env!("OUT_DIR"), "/forests.rs"));

impl Forest {
    fn vote(&self, features: &[f32]) -> f64 {
        let mut sum = 0.;
        for tree in self.0 {
            let mut i = 0;
            loop {
                match tree[i] {
                    Node::Leaf(p) => {
                        sum += p;
                        break;
                    }
                    Node::Split(feature, threshold, right) => {
                        i = if f64::from(features[feature as usize]) <= threshold {
                            i + 1
                        } else {
                            right as usize
                        };
                    }
                }
            }
        }
        sum / self.0.len() as f64
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Frame {
    pub attitude: Option<Rotation>,
    pub seconds: f64,
    pub horizontal: Vector,
    pub vertical: f64,
    pub signals: [f64; 4],
}
impl Frame {
    pub fn new(s: &Sample, last: Option<&Sample>) -> Option<(Self, Vector)> {
        let a = s.acceleration?;
        let gravity = s.acceleration_including_gravity - a;
        let norm = gravity.norm();
        if norm == 0. || !norm.is_finite() {
            return None;
        }
        let up = Vector {
            x: gravity.x / norm,
            y: gravity.y / norm,
            z: gravity.z / norm,
        };
        let vertical = a.dot(up);
        let horizontal = a - up * vertical;
        let seconds = s.time_ms / 1000.;
        let attitude = s.rotation.filter(|r| {
            r.timestamp
                .is_some_and(|t| (t - seconds).abs() <= GAP_MS / 1000.)
        });
        let change = (a - last.and_then(|s| s.acceleration).unwrap_or(a)).norm();
        Some((
            Self {
                attitude,
                seconds,
                horizontal,
                vertical,
                signals: [
                    horizontal.norm(),
                    vertical.abs(),
                    s.finite_rotation()?,
                    change,
                ],
            },
            up,
        ))
    }
}

pub(super) fn since(rows: &[Frame], start: f64) -> &[Frame] {
    &rows[rows.partition_point(|f| f.seconds < start)..]
}
fn window(rows: &[Frame], start: f64, end: f64) -> &[Frame] {
    let rows = since(rows, start);
    &rows[..rows.partition_point(|f| f.seconds <= end)]
}
fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}
pub(super) fn sd(values: &[f64]) -> f64 {
    let center = mean(values);
    (values.iter().map(|v| (v - center).powi(2)).sum::<f64>() / values.len() as f64).sqrt()
}
fn quantile(values: &mut [f64], fraction: f64) -> f64 {
    values.sort_unstable_by(f64::total_cmp);
    let i = (values.len() - 1) as f64 * fraction;
    let lo = values[i.floor() as usize];
    lo + i.fract() * (values[i.ceil() as usize] - lo)
}
pub(super) fn stable_rotation(rows: &[Frame]) -> bool {
    rows.len() >= 8
        && quantile(
            &mut rows.iter().map(|f| f.signals[2]).collect::<Vec<_>>(),
            0.9,
        ) <= MAX_ROTATION
}
pub(super) fn mean_force(rows: &[Frame]) -> f64 {
    rows.iter().map(|f| f.signals[0]).sum::<f64>() / rows.len() as f64
}
fn sum_horizontal(rows: &[Frame], clip: bool) -> Vector {
    rows.iter().fold(Vector::default(), |sum, f| {
        let scale = if clip {
            (MAX_ACCEL / f.signals[0]).min(1.)
        } else {
            1.
        };
        sum + f.horizontal * scale
    })
}
fn average(rows: &[Frame], clip: bool) -> Vector {
    let v = sum_horizontal(rows, clip);
    let n = rows.len() as f64;
    Vector {
        x: v.x / n,
        y: v.y / n,
        z: v.z / n,
    }
}
pub(super) fn horizontal(rows: &[Frame]) -> Vector {
    average(rows, true)
}

pub(super) fn probability(frames: &[Frame], now: f64) -> Option<f64> {
    let mut chunks = [[0.; 9]; 5];
    for (chunk, (far, near)) in
        chunks
            .iter_mut()
            .zip([(2., 0.), (5., 2.), (8., 5.), (15., 8.), (24., 15.)])
    {
        let rows = window(frames, now - far, now - near);
        if rows.len() < 2 {
            return None;
        }
        for i in 0..4 {
            let mut col: Vec<_> = rows.iter().map(|f| f.signals[i]).collect();
            chunk[i + 4] = sd(&col);
            chunk[i] = quantile(&mut col, 0.5);
        }
        chunk[8] = average(rows, false).norm();
    }
    let floors = [0.04, 0.04, 1., 0.04, 0.04, 0.04, 1., 0.04, 0.04];
    let mut features = [0_f32; 45];
    for (i, floor) in floors.into_iter().enumerate() {
        let reference = (chunks[2][i] + chunks[3][i] + chunks[4][i]) / 3.;
        for (j, chunk) in chunks.iter().enumerate() {
            features[j * 9 + i] = ((chunk[i] + floor) / (reference + floor)).ln() as f32;
        }
    }
    Some(STOP.vote(&features))
}

fn release_features(rows: &[Frame], stride: usize, features: &mut [f32]) {
    let mut col = Vec::with_capacity(rows.len());
    for i in 0..4 {
        col.clear();
        col.extend(rows.iter().map(|r| match i {
            0 => r.vertical,
            1 => r.signals[0],
            2 => r.signals[2],
            _ => r.vertical.hypot(r.signals[0]),
        }));
        features[i] = (col.iter().map(|v| v.abs()).sum::<f64>() / col.len() as f64) as f32;
        features[i + 4] = sd(&col) as f32;
        features[i + 8] = (col[stride..]
            .iter()
            .zip(&col)
            .map(|(a, b)| (a - b).abs())
            .sum::<f64>()
            / (col.len() - stride) as f64) as f32;
    }
    features[12] = average(rows, false).norm() as f32;
}
fn span(rows: &[Frame]) -> f64 {
    rows[rows.len() - 1].seconds - rows[0].seconds
}

pub(super) fn release_probability(frames: &[Frame]) -> Option<f64> {
    let windows = [(10, 0), (30, 0), (80, 30), (160, 80)];
    let n = frames.len();
    // Prefer the training model's 10 Hz slices, falling back as a unit for irregular delivery.
    let exact = n >= 160
        && windows.iter().all(|&(far, near)| {
            let rows = &frames[n - far..n - near];
            (span(rows) - (rows.len() - 1) as f64 / 10.).abs() <= 0.5
        });
    if !exact && (n < 2 || span(frames) < 15.5) {
        return None;
    }
    let mut features = [0_f32; 52];
    for (chunk, (far, near)) in features.chunks_mut(13).zip(windows) {
        if exact {
            release_features(&frames[n - far..n - near], 1, chunk);
            continue;
        }
        let now = frames[n - 1].seconds;
        let duration = (far - near) as f64 / 10.;
        let rows = window(frames, now - far as f64 / 10., now - near as f64 / 10.);
        if rows.len() < (duration * 4.) as usize || rows.len() as f64 > duration * 25. + 2. {
            return None;
        }
        let time = span(rows);
        if time <= 0. || duration - time > 0.5 {
            return None;
        }
        let dt = time / (rows.len() - 1) as f64;
        let stride = ((0.1 / dt).round() as usize).clamp(1, rows.len() - 1);
        release_features(rows, stride, chunk);
    }
    Some(RELEASE.vote(&features))
}
const LOW_VIBRATION: f64 = 0.0865;
pub(super) fn low_vibration(frames: &[Frame]) -> bool {
    let n = frames.len();
    if n < 12 {
        return false;
    }
    let rows = if n >= 30 && (span(&frames[n - 30..]) - 2.9).abs() <= 0.5 {
        &frames[n - 30..]
    } else {
        let recent = since(frames, frames[n - 1].seconds - 3.);
        if !(12..=77).contains(&recent.len()) || span(recent) < 2.4 {
            return false;
        }
        recent
    };
    mean_force(rows) < LOW_VIBRATION
        && sd(&rows.iter().map(|f| f.vertical).collect::<Vec<_>>()) < LOW_VIBRATION
}

const COHERENCE: f64 = 0.85;
fn coherent(rows: &[Frame]) -> bool {
    let force = sum_horizontal(rows, false).norm() / rows.len() as f64;
    let mag = mean_force(rows);
    force >= SUSTAINED && mag > 0. && force / mag >= COHERENCE
}
pub(super) fn sustained(frames: &[Frame], now: f64) -> Option<bool> {
    let rows = since(frames, now - 2.);
    (rows.len() >= 8).then(|| coherent(rows))
}

// A run may lack an uninterrupted departure impulse. Require a
// complete two-second window of aligned force and track vibration
// within the existing vibration-confirmation period.
pub(super) fn prior_run(frames: &[Frame], now: f64) -> bool {
    let width = BRAKE_WINDOW / 1000.;
    (0..(VIBRATION_MS / BRAKE_WINDOW) as usize).any(|i| {
        let rows = interval(frames, now - i as f64 * width, width);
        if rows.len() < 8 {
            return false;
        }
        let force = horizontal(rows).norm();
        force >= DEPARTURE_ACCEL
            && force >= COHERENCE * mean_force(rows)
            && rows
                .iter()
                .all(|f| f.signals[2] <= MAX_ROTATION && f.signals[0] <= MAX_ACCEL)
            && sd(&rows.iter().map(|f| f.vertical).collect::<Vec<_>>()) >= LOW_VIBRATION
    })
}

// A smooth, one-directional force can fool both forests. Follow the
// falling tail down to half the departure threshold once identified.
pub(super) fn smooth_acceleration(frames: &[Frame], now: f64, tracking: bool) -> bool {
    let rows = interval(frames, now, BRAKE_WINDOW / 1000.);
    if rows.len() < 8 {
        return false;
    }
    let force = horizontal(rows).norm();
    let threshold = if tracking {
        DEPARTURE_ACCEL / 2.
    } else {
        DEPARTURE_ACCEL
    };
    force >= threshold
        && force >= COHERENCE * mean_force(rows)
        && sd(&rows.iter().map(|f| f.signals[0]).collect::<Vec<_>>()) < LOW_VIBRATION
}
pub(super) fn settled(frames: &[Frame], now: f64) -> bool {
    let rows = since(frames, now - 0.5);
    rows.len() >= 2
        && now - rows[0].seconds >= 0.25
        && rows.windows(2).all(|w| span(w) <= 0.25)
        && !coherent(rows)
        && sustained(frames, now) == Some(false)
}
pub(super) fn attitude_change(a: Option<Rotation>, b: Option<Rotation>) -> f64 {
    use std::f64::consts::TAU;
    let Some((a, b)) = a.zip(b) else {
        return f64::INFINITY;
    };
    [a.alpha - b.alpha, a.beta - b.beta, a.gamma - b.gamma]
        .into_iter()
        .map(|v| {
            let arc = v.abs() % TAU;
            arc.min(TAU - arc)
        })
        .sum()
}
pub(super) fn angle(a: Vector, b: Vector) -> f64 {
    (a.dot(b) / (a.norm() * b.norm())).clamp(-1., 1.).acos()
}
pub(super) fn interval(rows: &[Frame], end: f64, duration: f64) -> &[Frame] {
    &rows[rows.partition_point(|f| f.seconds <= end - duration)
        ..rows.partition_point(|f| f.seconds <= end)]
}
// Match hasWalkingCadence: full vertical swings accompanied by horizontal
// motion that cancels over the window, not a sustained launch.
pub(super) fn walking_cadence(frames: &[Frame], now: f64) -> bool {
    let rows = interval(frames, now, 5.);
    let mut trough = false;
    let mut previous = f64::NEG_INFINITY;
    let mut intervals = 0;
    for row in rows {
        if row.vertical <= -0.5 {
            trough = true;
        }
        if !trough || row.vertical < 0.5 {
            continue;
        }
        trough = false;
        let period = row.seconds - previous;
        previous = row.seconds;
        intervals = if (0.35..=0.85).contains(&period) {
            intervals + 1
        } else {
            0
        };
        if intervals >= 5 {
            return mean_force(rows) >= DEPARTURE_ACCEL
                && horizontal(rows).norm() < DEPARTURE_ACCEL;
        }
    }
    false
}

pub(super) fn dwell_vibration(frames: &[Frame], now: f64) -> bool {
    let span = VIBRATION_MS / 3000.;
    let mut forces = [0.; 3];
    for (i, force) in forces.iter_mut().enumerate() {
        let rows = interval(frames, now - span * i as f64, span);
        if (rows.len() as f64) < 4. * span {
            return false;
        }
        *force = horizontal(rows).norm();
    }
    let [last, middle, first] = forces;
    // Below the damping band, check magnitudes too: alternating forces cancel.
    if first.max(middle).max(last) < DEPARTURE_ACCEL / 2. {
        return mean_force(interval(frames, now, 3. * span)) < DEPARTURE_ACCEL / 2.;
    }
    if !(DEPARTURE_ACCEL / 2. ..DEPARTURE_ACCEL).contains(&first)
        || first <= middle
        || middle <= last
    {
        return false;
    }
    if last < first / 2. {
        return true;
    }
    // The rebound may predate the streak. Require the same direction
    // throughout the extra window and the three decaying windows.
    let prior = interval(frames, now - 3. * span, span);
    if (prior.len() as f64) < 4. * span {
        return false;
    }
    let axis = horizontal(prior);
    let peak = axis.norm();
    peak >= DEPARTURE_ACCEL
        && last < peak / 2.
        && interval(frames, now, 4. * span)
            .iter()
            .all(|f| f.horizontal.dot(axis) > 0.)
}

// Shaking can hide a continuous acceleration. The first two seconds
// may only reach departure strength before the force becomes sustained.
pub(super) fn continuing_acceleration(frames: &[Frame], now: f64) -> bool {
    let width = BRAKE_WINDOW / 1000.;
    let recent = horizontal(interval(frames, now, width));
    if recent.norm() < SUSTAINED {
        return false;
    }
    let previous = horizontal(interval(frames, now - width, width));
    previous.norm() >= DEPARTURE_ACCEL
        && previous.dot(recent) >= COHERENCE * previous.norm() * recent.norm()
}

// An independent, sustained acceleration can corroborate the primary
// stop score even if the rebound is too small to measure.
pub(super) fn prior_acceleration(frames: &[Frame], now: f64) -> bool {
    let width = BRAKE_WINDOW / 1000.;
    let tail = horizontal(interval(frames, now, width));
    (1..(BRAKE_MEMORY / BRAKE_WINDOW) as usize).any(|i| {
        let rows = interval(frames, now - i as f64 * width, width);
        if rows.len() < 8 {
            return false;
        }
        let force = horizontal(rows);
        let mag = force.norm();
        let reversed = mag >= DEPARTURE_ACCEL
            && tail.norm() >= DEPARTURE_ACCEL / 2.
            && force.dot(tail) < -std::f64::consts::FRAC_1_SQRT_2 * mag * tail.norm();
        (mag >= SUSTAINED || reversed)
            && mag >= COHERENCE * mean_force(rows)
            && rows.iter().map(|f| f.signals[2]).sum::<f64>() <= MAX_ROTATION * rows.len() as f64
    })
}

// A late start has no reliable forward axis. Check the brake, the easing
// of that brake and a fading rebound in disjoint trailing windows. Keep in
// sync with midLegBrake in the replay reference.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum MidLegBrake {
    None,
    Fading,
    Rebound,
}
pub(super) fn mid_leg_brake(
    frames: &[Frame],
    now: f64,
    primary: Option<f64>,
    lasting: bool,
    scored: bool,
    seconds: f64,
) -> MidLegBrake {
    use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_2};
    const WIDTH: f64 = BRAKE_WINDOW / 1000.;
    const BLOCK: f64 = 2. * WIDTH;
    const BRAKE_END: f64 = BRAKE_MEMORY / 1000. - BLOCK;
    if !settled(frames, now) {
        return MidLegBrake::None;
    }
    let mut previous = now - seconds;
    let mut turn = 0.;
    for f in frames {
        let dt = f.seconds - previous;
        if dt > 0.25 {
            return MidLegBrake::None;
        }
        // A single turn through a right angle could reverse the sign.
        turn = if f.signals[2] > MAX_ROTATION {
            turn + dt * f.signals[2]
        } else {
            0.
        };
        if turn >= 90. {
            return MidLegBrake::None;
        }
        previous = f.seconds;
    }
    let window = |end: f64| interval(frames, now - end, BLOCK);
    let width = if scored { WIDTH / 2. } else { WIDTH };
    let recent = interval(frames, now - width, WIDTH);
    // Between primary scores, evaluate the 16 s release model only
    // after the acceleration shows a plausible reversal.
    let auxiliary = primary.is_none();
    let weak = primary.is_some_and(|p| p < 0.5);
    // A late subscription may only see one second of braking or the
    // initial impulse. Still require a separate fading tail.
    let onset = interval(frames, now - BLOCK + DEPARTURE_SECONDS, DEPARTURE_SECONDS);
    let peak = if auxiliary && horizontal(onset).norm() >= SUSTAINED {
        onset
    } else if weak && horizontal(window(width)).norm() > horizontal(recent).norm() {
        window(width)
    } else {
        recent
    };
    let tail = interval(frames, now, width);
    let impulse = horizontal(peak);
    let residual = horizontal(tail);
    let force = impulse.norm();
    let end = residual.norm();
    let steady = |rows: &[Frame]| {
        rows.iter().map(|f| f.signals[2]).sum::<f64>() <= MAX_ROTATION * rows.len() as f64
    };
    let stable = if auxiliary {
        steady(peak) && steady(tail)
    } else {
        steady(window(0.))
    };
    // A simultaneous stop vote can corroborate a fading tail once even
    // the mean of the individual magnitudes is below departure strength.
    let tail_force = mean_force(tail);
    if force < DEPARTURE_ACCEL
        || (scored && force < SUSTAINED)
        || !(DEPARTURE_ACCEL / 2. ..SUSTAINED).contains(&end)
        || end > force * 0.85
        || impulse.dot(residual) < COHERENCE * force * end
        || !stable
        || force < FRAC_1_SQRT_2 * mean_force(peak)
        || (end < FRAC_1_SQRT_2 * tail_force && (weak || tail_force >= DEPARTURE_ACCEL))
    {
        return MidLegBrake::None;
    }

    let along = |rows: &[Frame]| horizontal(rows).dot(impulse) / force;
    let opposes = |rows: &[Frame], minimum: f64| {
        let brake = horizontal(rows);
        let magnitude = brake.norm();
        let from = rows.last().and_then(|f| f.attitude);
        let to = peak.first().and_then(|f| f.attitude);
        // Even after accounting for the observed turn, the impulse
        // must still oppose the original force.
        magnitude >= minimum
            && steady(rows)
            && magnitude >= COHERENCE * mean_force(rows)
            && brake.dot(impulse) < -FRAC_1_SQRT_2 * magnitude * force
            && brake.dot(residual) < -FRAC_1_SQRT_2 * magnitude * end
            && (from.is_none()
                || to.is_none()
                || angle(brake, impulse) - attitude_change(from, to) > FRAC_PI_2)
    };
    let before = along(window(2. * BLOCK));
    if auxiliary {
        // Between primary ticks the previous vote can predate the
        // reversal. A weak, smooth impulse cannot confirm it on its own.
        let peak_vibration =
            sd(&peak.iter().map(|f| f.vertical).collect::<Vec<_>>()) >= LOW_VIBRATION;
        if seconds >= BRAKE_MEMORY / 1000. && force < SUSTAINED && !peak_vibration {
            return MidLegBrake::None;
        }
        let reversal = before < DEPARTURE_ACCEL
            && [WIDTH, DEPARTURE_SECONDS].iter().any(|&span| {
                let brake = interval(frames, now - seconds + span, span);
                // A one-second jolt can be a movement at the platform.
                // It cannot corroborate a stronger departure impulse.
                let minimum = if span == DEPARTURE_SECONDS {
                    DEPARTURE_ACCEL.max(force)
                } else {
                    DEPARTURE_ACCEL
                };
                opposes(brake, minimum)
                    && sd(&brake.iter().map(|f| f.vertical).collect::<Vec<_>>()) >= LOW_VIBRATION
            })
            && release_probability(frames) >= Some(0.5);
        if !reversal {
            return MidLegBrake::None;
        }
        // A smooth deceleration can resemble a rebound. When more than
        // half the peak remains, wait for a distinct impact or for the
        // primary score to corroborate the stop after the force subsides.
        if smooth_acceleration(frames, now, true)
            && end > force / 2.
            && (end >= DEPARTURE_ACCEL
                || sd(&peak.iter().map(|f| f.signals[0]).collect::<Vec<_>>()) < LOW_VIBRATION)
            && !peak_vibration
        {
            return MidLegBrake::Fading;
        }
        return MidLegBrake::Rebound;
    }
    let brake = window(BRAKE_END);
    // A weak brake needs both a stop vote and a distinct subsequent impulse.
    if primary >= Some(0.5)
        && (lasting || scored || end < DEPARTURE_ACCEL)
        && (scored || before < DEPARTURE_ACCEL / 2.)
        && (opposes(brake, DEPARTURE_ACCEL) || opposes(window(BRAKE_END - WIDTH), DEPARTURE_ACCEL))
    {
        return MidLegBrake::Rebound;
    }
    let easing = along(window(BRAKE_END - BLOCK));
    // Before the normal arrival window, a reversal unsupported by the
    // model must last through two independent windows and peak strongly.
    let previous = along(interval(frames, now - 2. * WIDTH, WIDTH));
    let preceding = along(interval(frames, now - 3. * WIDTH, WIDTH));
    // A long, fading impulse can occupy half the history. Look for
    // the original braking force in the first two seconds and require
    // a distinct lull before the sustained, opposite-direction impulse.
    let initial = interval(frames, now - BRAKE_END - WIDTH, WIDTH);
    let next = along(interval(frames, now - BRAKE_END, WIDTH));
    let middle = along(window(BRAKE_END - 2. * BLOCK));
    if previous >= DEPARTURE_ACCEL
        && preceding >= DEPARTURE_ACCEL
        && along(recent) >= DEPARTURE_ACCEL
        && along(interval(frames, now - 4. * WIDTH, WIDTH)) >= DEPARTURE_ACCEL
        && horizontal(initial).norm() >= COHERENCE * previous.max(force)
        && opposes(initial, DEPARTURE_ACCEL)
        && (along(initial) * COHERENCE..0.).contains(&next)
        && middle.abs() < DEPARTURE_ACCEL / 2.
        && sd(&initial.iter().map(|f| f.vertical).collect::<Vec<_>>()) >= LOW_VIBRATION
    {
        return MidLegBrake::Rebound;
    }
    // A smooth initial acceleration followed by the onset of track
    // vibration is a departure. For a reversal without a score, require
    // that the train was already vibrating during the original brake.
    let strong = lasting
        || ((previous >= DEPARTURE_ACCEL
            && previous.max(force) >= SUSTAINED
            && horizontal(brake).norm() >= COHERENCE * previous.max(force))
            && sd(&brake.iter().map(|f| f.vertical).collect::<Vec<_>>()) >= LOW_VIBRATION);
    if strong
        && opposes(brake, SUSTAINED)
        && along(brake) < easing
        && easing < 0.
        && along(window(BRAKE_END - 2. * BLOCK)) < DEPARTURE_ACCEL / 2.
        && before < force * 0.85
    {
        MidLegBrake::Rebound
    } else {
        MidLegBrake::Fading
    }
}

// With no calibrated departure, a reversal must exceed the possible phone turn.
pub(super) fn rebound(frames: &[Frame], now: f64) -> bool {
    let start = now - BRAKE_MEMORY / 1000.;
    let width = BRAKE_WINDOW / 1000.;
    let brake = &frames[..frames.partition_point(|f| f.seconds < start + 2. * width)];
    if brake.len() < 16 || !settled(frames, now) {
        return false;
    }
    let mut previous = start;
    let mut turn = 0.;
    for row in frames {
        if row.seconds - previous > 0.25 {
            return false;
        }
        turn += row.signals[2].abs() * (row.seconds - previous);
        previous = row.seconds;
    }
    let initial = horizontal(brake);
    let braking = initial.norm();
    if braking < DEPARTURE_ACCEL || braking < COHERENCE * mean_force(brake) {
        return false;
    }
    let peak = &frames[frames.partition_point(|f| f.seconds < now - 2. * width)
        ..frames.partition_point(|f| f.seconds < now - width)];
    let tail = since(frames, now - width);
    if peak.len() >= 8 && tail.len() >= 8 {
        let force = horizontal(peak);
        let fading = horizontal(tail);
        let mag = force.norm();
        let current = fading.norm();
        if mag < SUSTAINED
            && current >= DEPARTURE_ACCEL
            && current <= mag * 0.85
            && force.dot(fading) >= mag * current * COHERENCE
            && mag >= COHERENCE * mean_force(peak)
            && current >= COHERENCE * mean_force(tail)
            && angle(initial, force) > (90. + turn) * std::f64::consts::PI / 180.
        {
            return true;
        }
    }
    // After settling, handling between windows is allowed if the poses match.
    if braking < SUSTAINED || !low_vibration(frames) {
        return false;
    }
    let span = 2. * width;
    let intervals = [2., 1., 0.].map(|i| interval(frames, now - i * span, span));
    if intervals.iter().any(|r| r.len() < 16) {
        return false;
    }
    let [peak, middle, tail] = intervals.map(horizontal);
    let mag = peak.norm();
    let residual = middle.norm();
    let end = tail.norm();
    let reference = brake[brake.len() - 1].attitude;
    let excursion = |rows: &[Frame]| {
        rows.iter()
            .map(|f| attitude_change(reference, f.attitude))
            .fold(0., f64::max)
    };
    (DEPARTURE_ACCEL..SUSTAINED).contains(&mag)
        && mag >= COHERENCE * mean_force(intervals[0])
        && residual >= COHERENCE * mean_force(intervals[1])
        && peak.dot(middle) >= COHERENCE * mag * residual
        && mag > residual
        && residual > end
        && end < mag / 2.
        && angle(initial, peak)
            > std::f64::consts::FRAC_PI_2 + (excursion(brake) + excursion(intervals[0]))
}

fn project_horizontal(f: &Frame) -> Option<Vector> {
    let r = f.attitude?;
    let timestamp = r.timestamp?;
    // Even within GAP_MS, skew during a fast turn can mimic a reversal.
    if ((f.seconds * 1000. - timestamp * 1000.) * f.signals[2]).abs() >= HANDLING_DEGREES * 1000. {
        return None;
    }
    let (sa, ca) = r.alpha.sin_cos();
    let (sb, cb) = r.beta.sin_cos();
    let (sg, cg) = r.gamma.sin_cos();
    let Vector { x, y, z } = f.horizontal;
    let across = cg * x + sg * z;
    let along = sb * (sg * x - cg * z) + cb * y;
    Some(Vector {
        x: ca * across - sa * along,
        y: sa * across + ca * along,
        z: 0.,
    })
}

#[derive(Default, Serialize, Deserialize)]
struct NetForce {
    x: f64,
    y: f64,
    total: f64,
    rotation: f64,
    count: usize,
}

#[derive(Serialize, Deserialize)]
struct DirectionSupport {
    heading: [f64; 2],
    confirmed: bool,
}

// See observeEarlierForce. Summarize frames leaving the model window
// without extending that window or retaining a second sample history.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct EarlierForce {
    pub departure: f64,
    block: u64,
    pub last: f64,
    x: f64,
    y: f64,
    total: f64,
    rotation: f64,
    count: usize,
    #[serde(rename = "lastActive")]
    last_active: Option<f64>,
    net: Option<NetForce>,
    tentative: Option<[f64; 2]>,
    #[serde(default)]
    underway: bool,
    #[serde(default)]
    turn: f64,
    #[serde(default)]
    lateral: f64,
    support: Option<DirectionSupport>,
    pub drive: Option<[f64; 2]>,
    pub braking: bool,
}
impl EarlierForce {
    pub fn observe(prior: Option<Self>, f: &Frame, departure: f64, run_start: f64) -> Option<Self> {
        const WIDTH: f64 = 2. * BRAKE_WINDOW / 1000.;
        // A held stop can restart motion without changing the guidance departure.
        let start = departure.max(run_start - DEPARTURE_SECONDS * 1000.);
        let elapsed = f.seconds - start / 1000.;
        if elapsed < 0. {
            return None;
        }
        let prior = prior.filter(|p| p.departure == departure && f.seconds - p.last <= 0.25);
        let block = (elapsed / WIDTH) as u64;
        // Do not treat the first brake after a gap as a departure.
        if prior.is_none() && (block != 0 || elapsed > 0.25) {
            return None;
        }
        let mut next = prior.unwrap_or_else(|| Self {
            departure,
            underway: true,
            ..Default::default()
        });
        // A turn can hide a coast. Use the net force over each departure
        // interval, including rotating samples only as a veto.
        if ((next.last - start / 1000.) / DEPARTURE_SECONDS).floor()
            != (elapsed / DEPARTURE_SECONDS).floor()
            && let Some(net) = next.net.take()
            && net.count >= (4. * DEPARTURE_SECONDS) as usize
            && net.rotation > MAX_ROTATION * net.count as f64
        {
            let size = net.x.hypot(net.y);
            if size < (DEPARTURE_ACCEL / 2.) * net.count as f64 {
                return None;
            }
            // One-second means can reject an opposing force but can
            // never overwrite the initial four-second reference.
            if let Some([x, y]) = next.tentative
                && x * net.x + y * net.y <= -COHERENCE * net.total * x.hypot(y)
            {
                return None;
            }
        }
        if block != next.block {
            if elapsed - block as f64 * WIDTH > 0.25 {
                return None;
            }
            let size = next.x.hypot(next.y);
            let full = next.count >= (4. * WIDTH) as usize;
            let count = next.count as f64;
            let strong = full && size >= DEPARTURE_ACCEL * count;
            // A turn can delay resolving the direction, but the force must
            // persist until then. Never pick a brake after coasting.
            if next.block == 0 && !strong {
                return None;
            }
            let mut tentative = next.tentative;
            let mut support = None;
            if strong && size >= COHERENCE * next.total {
                let heading = [next.x / size, next.y / size];
                let conflicts = |[x, y]: [f64; 2]| x * heading[0] + y * heading[1] <= 0.;
                // Disambiguation after handling requires stronger,
                // independently supported evidence.
                if let Some(initial) = tentative
                    && conflicts(initial)
                    && (next
                        .support
                        .as_ref()
                        .is_none_or(|s| !s.confirmed || conflicts(s.heading))
                        || size <= initial[0].hypot(initial[1]) * count)
                {
                    return None;
                }
                tentative = None;
                // Follow curves without letting a brake reverse the axis.
                next.braking = next.drive.is_some_and(conflicts);
                if !next.braking {
                    next.drive = Some(heading);
                }
            } else if next.drive.is_none() {
                // With a quiet phone, check the net force over the full block too.
                let turning = next.rotation > MAX_ROTATION * count;
                let force = if turning { next.total } else { size };
                if force < (DEPARTURE_ACCEL / 2.) * count {
                    return None;
                }
                if let Some([x, y]) = tentative {
                    if full
                        && size >= (DEPARTURE_ACCEL / 2.) * count
                        && x * next.x + y * next.y <= 0.
                    {
                        // Require two independent blocks of non-rotating
                        // evidence after a turn with lateral motion.
                        let heading = [next.x / size, next.y / size];
                        let confirmed = next.support.as_ref().is_some_and(|s| {
                            s.heading[0] * heading[0] + s.heading[1] * heading[1] >= COHERENCE
                        });
                        if !next.underway
                            || (!confirmed
                                && (next.turn < HANDLING_DEGREES
                                    || next.lateral < (DEPARTURE_ACCEL / 2.) * count * x.hypot(y)))
                        {
                            return None;
                        }
                        support = Some(DirectionSupport { heading, confirmed });
                    }
                } else {
                    tentative = Some([next.x / count, next.y / count]);
                }
            }
            next = Self {
                departure,
                block,
                last: next.last,
                last_active: if next.drive.is_none() {
                    next.last_active
                } else {
                    None
                },
                tentative,
                underway: next.underway,
                support,
                drive: next.drive,
                braking: next.braking,
                ..Default::default()
            };
        }
        let projected = project_horizontal(f)?;
        // Never reinterpret a launch from rest as an uncertain running start.
        if elapsed < DEPARTURE_SECONDS && f.signals[0] < DEPARTURE_ACCEL {
            next.underway = false;
        }
        // Coasting can straddle two strong blocks while the axis is unresolved.
        if next.drive.is_none() && f.signals[0] >= DEPARTURE_ACCEL / 2. {
            if next.last_active.is_some_and(|t| f.seconds - t > 0.5) {
                return None;
            }
            if next.last_active.is_some() || f.signals[0] >= DEPARTURE_ACCEL {
                next.last_active = Some(f.seconds);
            }
        }
        let scale = (MAX_ACCEL / f.signals[0]).min(1.);
        let x = projected.x * scale;
        let y = projected.y * scale;
        if let Some([a, b]) = next.tentative {
            if f.signals[2] > MAX_ROTATION {
                next.turn += f.signals[2] * (f.seconds - next.last);
            }
            next.lateral += (x * b - y * a).abs();
        }
        if next.drive.is_none() && next.last_active.is_some() {
            let net = next.net.get_or_insert_default();
            net.x += x;
            net.y += y;
            net.total += f.signals[0];
            net.rotation += f.signals[2];
            net.count += 1;
        }
        // Rotation can weaken the evidence but cannot establish a train axis.
        if f.signals[2] <= MAX_ROTATION {
            next.x += x;
            next.y += y;
        }
        next.total += f.signals[0];
        next.rotation += f.signals[2];
        next.count += 1;
        next.last = f.seconds;
        Some(next)
    }
}

pub(super) enum ProjectedRelease {
    QuietRebound,
    TurningRebound,
    GradualBrake([f64; 2]),
    AfterTurn([f64; 2]),
}

// See hasProjectedRelease. Use a common horizontal plane even when the
// phone is turned between braking and release. The heading is relative.
pub(super) fn projected_release(frames: &[Frame], now: f64, pattern: ProjectedRelease) -> bool {
    if !settled(frames, now) {
        return false;
    }
    const WIDTH: f64 = BRAKE_WINDOW / 1000.;
    const N: usize = (BRAKE_MEMORY / BRAKE_WINDOW) as usize;
    #[derive(Default, Clone, Copy)]
    struct Bin {
        sum: Vector,
        count: usize,
        rotation: f64,
        energy: f64,
    }
    let mut bins = [Bin::default(); N];
    let mut projected = Vec::new();
    let mut previous = now - BRAKE_MEMORY / 1000.;
    for f in frames {
        let Some(horizontal) = project_horizontal(f) else {
            return false;
        };
        if f.seconds - previous > 0.25 {
            return false;
        }
        previous = f.seconds;
        let Some(bin) = bins.get_mut(((now - f.seconds) / WIDTH) as usize) else {
            continue;
        };
        // Only clip impulses in the long-term averages, never in settled.
        if f.seconds >= now - 2. {
            projected.push(Frame { horizontal, ..*f });
        }
        bin.sum = bin.sum + horizontal * (MAX_ACCEL / f.signals[0]).min(1.);
        bin.count += 1;
        bin.rotation += f.signals[2];
        bin.energy += f.signals[0].powi(2);
    }
    if bins.iter().any(|b| b.count < 8)
        || bins[0].energy > bins[0].count as f64 * MAX_ACCEL.powi(2)
        || !settled(&projected, now)
    {
        return false;
    }
    let turning =
        bins[0].rotation + bins[1].rotation > (bins[0].count + bins[1].count) as f64 * MAX_ROTATION;
    // Four-second averages every two seconds, newest first.
    let mut forces = [Vector::default(); N - 1];
    for (out, pair) in forces.iter_mut().zip(bins.windows(2)) {
        let count = (pair[0].count + pair[1].count) as f64;
        *out = (pair[0].sum + pair[1].sum) * (1. / count);
    }
    if let ProjectedRelease::AfterTurn([x, y]) = pattern {
        // Three consecutive eight-second intervals: braking, handling, rest.
        let prior = Vector { x, y, z: 0. };
        let (brake, fading) = (forces[10], forces[8]);
        let (a, b) = (brake.norm(), fading.norm());
        let min_brake = DEPARTURE_ACCEL * DEPARTURE_SECONDS / (2. * WIDTH);
        return b >= DEPARTURE_ACCEL / 2.
            && b < a * 0.85
            && brake.dot(fading) >= COHERENCE * a * b
            && prior.dot(brake) <= -min_brake
            && prior.dot(fading) <= -min_brake
            && bins[4..8]
                .iter()
                .all(|bin| prior.dot(bin.sum) < bin.count as f64 * DEPARTURE_ACCEL)
            && bins[4..8]
                .iter()
                .any(|bin| bin.rotation > bin.count as f64 * MAX_ROTATION)
            && forces[4..7]
                .iter()
                .all(|force| force.norm() < DEPARTURE_ACCEL)
            && bins[..4].iter().all(|bin| {
                bin.rotation <= bin.count as f64 * MAX_ROTATION
                    && bin.energy < bin.count as f64 * DEPARTURE_ACCEL.powi(2)
            });
    }
    if matches!(pattern, ProjectedRelease::QuietRebound) {
        if turning {
            return false;
        }
        // After handling under braking, require eight seconds of braking
        // and two coherent, fading two-second windows in the opposite direction.
        let (brake, continuation) = (forces[10], forces[8]);
        let peak = bins[1].sum * (1. / bins[1].count as f64);
        let tail = bins[0].sum * (1. / bins[0].count as f64);
        let (a, b, force, end) = (brake.norm(), continuation.norm(), peak.norm(), tail.norm());
        return bins[8..]
            .iter()
            .any(|bin| bin.rotation > bin.count as f64 * MAX_ROTATION)
            && a.min(b) >= SUSTAINED
            && brake.dot(continuation) >= COHERENCE * a * b
            && brake.dot(peak) < 0.
            && continuation.dot(peak) < 0.
            && brake.dot(tail) < 0.
            && continuation.dot(tail) < 0.
            && force < SUSTAINED
            && end >= DEPARTURE_ACCEL
            && end <= force * 0.85
            && peak.dot(tail) >= COHERENCE * force * end
            && force >= COHERENCE * (bins[1].energy / bins[1].count as f64).sqrt()
            && end >= COHERENCE * (bins[0].energy / bins[0].count as f64).sqrt();
    }
    if !turning {
        return false;
    }
    let (first, second, tail) = (forces[4], forces[2], forces[0]);
    let (a, b, end) = (first.norm(), second.norm(), tail.norm());
    let peak = a.max(b);
    let direction = if a > b { first } else { second };
    let aligned = peak >= DEPARTURE_ACCEL
        && a.min(b) >= DEPARTURE_ACCEL / 2.
        && end > 0.
        && end < SUSTAINED
        && end < peak * 0.85
        && first.dot(second) >= COHERENCE * a * b
        && direction.dot(tail) >= std::f64::consts::FRAC_1_SQRT_2 * peak * end;
    if !aligned {
        return false;
    }
    if let ProjectedRelease::GradualBrake([x, y]) = pattern {
        let prior = Vector { x, y, z: 0. };
        return prior.dot(first) <= -std::f64::consts::FRAC_1_SQRT_2 * a
            && prior.dot(second) <= -std::f64::consts::FRAC_1_SQRT_2 * b
            && b < a * 0.85
            && end < b.min(a / 2.).min(DEPARTURE_ACCEL);
    }
    forces[6..].iter().any(|brake| {
        brake.norm() >= DEPARTURE_ACCEL && brake.dot(first) < 0. && brake.dot(second) < 0.
    })
}
