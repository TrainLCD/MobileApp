use super::{Deserialize, Effects, FRESH_MS, Fix, History, STOP_SPEED, Stop};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Missed {
    elapsed: f64,
    target: f64,
    following: f64,
    restart_elapsed: Option<f64>,
    following_run: Option<f64>,
    excludes_following: bool,
}
impl Missed {
    fn possible(&self) -> bool {
        // Dwell at a rejected stop is not part of the next run.
        let restarted = self
            .restart_elapsed
            .zip(self.following_run)
            .is_some_and(|(start, run)| run > 0. && self.elapsed - start >= run * 0.6);
        !self.excludes_following
            && (restarted
                || (self.elapsed - self.target).abs() >= (self.elapsed - self.following).abs())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    target: Stop,
    fix: Option<Fix>,
    auto: bool,
    same_route: bool,
    corrected: bool,
    covers_both: bool,
    held: bool,
    overlaps_target: bool,
    early: bool,
    covers_target: bool,
    ambiguous: bool,
    missed: Option<Missed>,
    restarted: bool,
    recovered: Option<Stop>,
}

impl History {
    pub(super) fn stop(
        &mut self,
        input: Observation,
        at: f64,
        effects: &mut Effects,
    ) -> &'static str {
        let fix = input.fix.as_ref();
        let mut hold = if fix
            .and_then(|f| f.speed_at(at))
            .is_some_and(|s| s > STOP_SPEED)
        {
            Some("moving")
        } else if input.auto {
            Some("auto-mode")
        } else if !input.same_route {
            Some("route-changed")
        } else if input.corrected {
            Some("manual-correction")
        } else if fix
            .and_then(|f| f.timestamp)
            .is_some_and(|t| at - t <= FRESH_MS)
            && !input.covers_both
            && !input.held
            && !input.overlaps_target
            && !input.early
        {
            Some("fresh-location")
        } else {
            None
        };
        if (input.ambiguous
            || (!input.restarted && input.missed.as_ref().is_some_and(Missed::possible)))
            && (hold.is_none() || (hold == Some("fresh-location") && input.covers_target))
        {
            if let Some(d) = &mut self.departure {
                d.ambiguous = true;
            }
            hold.get_or_insert("ambiguous-stop");
        }
        let recovered = input.recovered.filter(|_| hold == Some("ambiguous-stop"));
        if recovered.is_none()
            && let Some(reason) = hold
        {
            effects.hold = Some(reason);
            return reason;
        }
        self.position = Some(recovered.unwrap_or(input.target));
        self.arrived = true;
        self.approach = None;
        self.departure = None;
        if recovered.is_some() {
            "stop-pair"
        } else {
            "imu-arrival"
        }
    }
}
