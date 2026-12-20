//! Replay an already loaded recording in one native call. No ride state or
//! per-sample JS callbacks. Timings intentionally exclude input decoding.
use super::*;
use detector::Phase;
use std::time::Instant;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    leg_index: usize,
    sample: Sample,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Field {
    time_ms: f64,
    magnitude: f64,
}

#[derive(Deserialize)]
pub(super) struct Recording {
    legs: Vec<Leg>,
    motion: Vec<Row>,
    field: Vec<Field>,
    magnetic: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    samples: usize,
    decisions: usize,
    transitions: Vec<(f64, Phase)>,
    candidates: Vec<f64>,
    compute_ms: f64,
    p95_sample_ms: f64,
}

impl Recording {
    pub fn run(self) -> Result<String, String> {
        let samples = self.motion.len();
        if samples == 0 {
            return Err("empty recording".into());
        }
        let mut trial = Trial::new();
        let mut estimator = None;
        let mut current = None;
        let mut field = self.field.into_iter().peekable();
        let mut timings = Vec::with_capacity(samples);
        let mut candidates = Vec::new();
        let mut transitions = Vec::new();
        let mut phase = Phase::Waiting;
        let mut candidate = false;
        let mut decisions = 0;
        let start = Instant::now();
        for row in self.motion {
            let tick = Instant::now();
            if current != Some(row.leg_index) {
                let leg = *self
                    .legs
                    .get(row.leg_index)
                    .ok_or("missing recording leg")?;
                estimator = Some(Estimator::new(leg, None));
                current = Some(row.leg_index);
                candidate = false;
            }
            let t = row.sample.time_ms;
            while let Some(f) = field.next_if(|f| f.time_ms <= t) {
                trial.field(f.time_ms, f.magnitude);
            }
            if let Some(decision) = trial.step(row.sample, self.magnetic, None, None) {
                decisions += 1;
                if decision.guarded_restart != phase {
                    phase = decision.guarded_restart;
                    transitions.push((t, phase));
                }
            }
            if let Some(state) = &mut estimator {
                state.step(&row.sample, None);
                let next = state.snapshot().arrival_candidate;
                if next && !candidate {
                    candidates.push(t)
                }
                candidate = next;
            }
            timings.push(tick.elapsed().as_secs_f64() * 1000.);
        }
        let compute_ms = start.elapsed().as_secs_f64() * 1000.;
        timings.sort_unstable_by(f64::total_cmp);
        let p95_sample_ms = timings[(samples * 95).div_ceil(100) - 1];
        serde_json::to_string(&Report {
            samples,
            decisions,
            transitions,
            candidates,
            compute_ms,
            p95_sample_ms,
        })
        .map_err(|e| e.to_string())
    }
}
