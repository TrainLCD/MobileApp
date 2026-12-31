//! Normal guidance consumes device events on the native sensor queue. Only
//! control boundaries, decisions and distance transitions wake the JS owner.
use super::*;
use std::time::Instant;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(super) enum Input {
    Configure {
        #[serde(default)]
        checkpoint: bool,
        leg: Option<Leg>,
        magnetic: bool,
        previous_ms: Option<f64>,
        keep_gap: bool,
        #[serde(default)]
        background: bool,
        moving: bool,
        #[serde(default)]
        start_mid_leg: bool,
    },
    Context {
        leg: Option<Leg>,
        keep_gap: bool,
        #[serde(default)]
        background: bool,
        wake_after_ms: Option<f64>,
    },
    Summary {
        enabled: bool,
    },
    Pressure {
        enabled: bool,
        series: Option<u64>,
        samples: Vec<Reading>,
    },
    Field {
        time_ms: f64,
        magnitude: f64,
    },
    Motion {
        data: sensor::Measurement,
        distance: bool,
    },
    Clock {
        #[serde(default)]
        include_departure: bool,
    },
    Cursor,
    Checkpoint,
    Take,
    Metrics {
        enabled: bool,
    },
}

// The shared barometer owner computes the hysteresis and delivery lag once.
// Age and range eligibility must still be evaluated at the actual sensor time.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Reading {
    time_ms: f64,
    pressure: f64,
    range_hpa: Option<f64>,
    stable: Option<bool>,
    delivery_lag_ms: f64,
    recent: Option<f64>,
}

#[derive(Default)]
pub(super) struct Feed {
    leg: Option<Leg>,
    magnetic: bool,
    keep_gap: bool,
    background: bool,
    configured: bool,
    start_mid_leg: bool,
    mid_leg_expired: bool,
    moving: bool,
    last: Option<f64>,
    wake: Option<f64>,
    // A checkpoint restores the running state, but never re-emits its edge.
    // Retain only the current run's original sparse update, not its samples.
    departure: Option<String>,
    pressure: Option<(Option<u64>, Vec<Reading>)>,
    offset: usize,
    history: Vec<Record>,
    checkpoint: bool,
    metrics: Option<Metrics>,
    summary: Option<Counts>,
    interrupted: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    first: Option<f64>,
    last: Option<f64>,
    complete: u64,
    incomplete: u64,
    duplicate: u64,
    past: u64,
    invalid_gravity: u64,
    invalid_while_turning: u64,
    realigned: u64,
}

impl Counts {
    fn observe(&mut self, sample: &Sample, total: Option<Vector>) {
        self.first.get_or_insert(sample.time_ms);
        self.last = Some(sample.time_ms);
        self.complete += 1;
        if let (Some(raw), Some(linear)) = (total, sample.acceleration)
            && !(7. ..=12.).contains(&(raw - linear).norm())
        {
            self.invalid_gravity += 1;
            if sample
                .rotation_deg_per_second
                .is_some_and(|v| v > MAX_ROTATION)
            {
                self.invalid_while_turning += 1;
            }
            if sample.horizontal().is_some() {
                self.realigned += 1;
            }
        }
    }
}

#[derive(Default, Serialize)]
pub(super) struct Metrics {
    durations: Vec<f64>,
    decisions: Vec<f64>,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Record {
    Field {
        time_ms: f64,
        magnitude: f64,
    },
    IncompleteMotion {
        time_ms: Option<f64>,
    },
    Moving {
        time_ms: f64,
    },
    Stopped {
        time_ms: f64,
    },
    Applied {
        #[serde(skip_serializing_if = "Option::is_none")]
        comparison: Option<Comparison>,
    },
    Observe {
        now_ms: f64,
        periodic: bool,
    },
    Invalidate {
        reason: String,
    },
    ResetTrial,
    Motion {
        sample: Sample,
        leg: Option<Leg>,
        magnetic: bool,
        pressure: Option<trial::Pressure>,
    },
    Estimate {
        sample: Sample,
        #[serde(skip_serializing_if = "Option::is_none")]
        received_at_ms: Option<f64>,
    },
}

impl Feed {
    // Older JS bundles replay records. The new owner takes a snapshot of
    // the actual detector on demand and retains no second copy of inputs.
    fn record(&mut self, record: Record) {
        if self.checkpoint {
            self.offset += 1;
        } else {
            self.history.push(record);
        }
    }

    // Only sessions handed to the live sensor owner journal JS operations.
    // Prior inputs are already retained by the JS owner. Reads are not inputs.
    pub(super) fn record_control(&mut self, event: &Event) {
        if !self.configured {
            return;
        }
        let record = match *event {
            Event::Stopped { time_ms } => Record::Stopped { time_ms },
            Event::Applied { comparison } => Record::Applied { comparison },
            Event::Moving { time_ms, .. } => Record::Moving { time_ms },
            Event::IncompleteMotion { time_ms } => Record::IncompleteMotion { time_ms },
            Event::Field { time_ms, magnitude } => Record::Field { time_ms, magnitude },
            Event::Motion {
                sample,
                leg,
                magnetic,
                pressure,
                ..
            } => Record::Motion {
                sample,
                leg,
                magnetic,
                pressure,
            },
            Event::Estimate {
                sample,
                received_at_ms,
            } => Record::Estimate {
                sample,
                received_at_ms,
            },
            Event::Observe { now_ms, periodic } => Record::Observe { now_ms, periodic },
            Event::Invalidate { ref reason } => Record::Invalidate {
                reason: reason.clone(),
            },
            _ => return,
        };
        self.record(record);
    }

    fn evidence(&self, time: f64) -> Option<trial::Pressure> {
        let (series, readings) = self.pressure.as_ref()?;
        let sample = readings.iter().rev().find(|s| s.time_ms <= time);
        let recent = sample
            .filter(|s| time - s.time_ms <= 1000.)
            .and_then(|s| s.recent);
        let delivered = readings
            .last()
            .filter(|s| (0. ..=1500.).contains(&(time - (s.time_ms + s.delivery_lag_ms))))
            .and_then(|s| s.recent);
        Some(trial::Pressure::from_reading(
            *series,
            sample.map(|s| {
                (
                    s.time_ms,
                    s.pressure,
                    s.range_hpa,
                    s.stable,
                    time - s.time_ms > 3000. + s.delivery_lag_ms,
                )
            }),
            recent,
            delivered,
        ))
    }
    fn measured(&mut self, start: Instant, decision: bool) {
        if let Some(m) = &mut self.metrics {
            let ms = start.elapsed().as_secs_f64() * 1000.;
            m.durations.push(ms);
            if decision {
                m.decisions.push(ms)
            }
        }
    }
}

impl Session {
    pub(super) fn live_input(&mut self, input: Input, start: Instant) -> Result<String, String> {
        use Input::*;
        let feed = &mut self.live;
        match input {
            Configure {
                checkpoint,
                leg,
                magnetic,
                previous_ms,
                keep_gap,
                background,
                moving,
                start_mid_leg,
            } => {
                feed.leg = leg;
                feed.configured = true;
                feed.checkpoint = checkpoint;
                feed.magnetic = magnetic;
                feed.last = match (feed.last, previous_ms) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (a, b) => a.or(b),
                };
                feed.keep_gap = keep_gap;
                feed.background = background;
                feed.moving = moving;
                feed.start_mid_leg = start_mid_leg && !moving && feed.last.is_none();
                feed.wake = None;
            }
            Context {
                leg,
                keep_gap,
                background,
                wake_after_ms,
            } => {
                feed.leg = leg;
                feed.keep_gap = keep_gap;
                feed.background = background;
                feed.wake = feed.last.zip(wake_after_ms).map(|(t, delay)| t + delay);
            }
            Pressure {
                enabled,
                series,
                samples,
            } => feed.pressure = enabled.then_some((series, samples)),
            Summary { enabled } => {
                let old = std::mem::replace(&mut feed.summary, enabled.then(Counts::default));
                return serde_json::to_string(&old).map_err(|e| e.to_string());
            }
            Field { time_ms, magnitude } => {
                if self.trial.field(time_ms, magnitude) {
                    feed.record(Record::Field { time_ms, magnitude });
                }
            }
            Clock { include_departure } => {
                if include_departure
                    && self.trial.running()
                    && let Some(departure) = &feed.departure
                {
                    return Ok(serde_json::json!([feed.last, departure]).to_string());
                }
                return Ok(serde_json::json!(feed.last).to_string());
            }
            Cursor => return Ok((feed.offset + feed.history.len()).to_string()),
            Take if !feed.checkpoint => {
                let data = serde_json::to_string(&(feed.offset, &feed.history))
                    .map_err(|e| e.to_string())?;
                feed.history = Vec::new();
                feed.offset = 0;
                return Ok(data);
            }
            Checkpoint | Take => {
                #[derive(Serialize)]
                #[serde(rename_all = "camelCase")]
                enum State<'a> {
                    Trial(&'a Trial),
                    Estimator(&'a Estimator),
                }
                let state = match &self.estimator {
                    Some(estimator) => State::Estimator(estimator),
                    None => State::Trial(&self.trial),
                };
                return serde_json::to_string(&state).map_err(|e| e.to_string());
            }
            Metrics { enabled } => {
                let old =
                    std::mem::replace(&mut feed.metrics, enabled.then(self::Metrics::default));
                return serde_json::to_string(&old).map_err(|e| e.to_string());
            }
            Motion { data, distance } => {
                let total = data.total();
                let time_ms = data.time();
                let Some(sample) = data
                    .sample()
                    .filter(|s| s.rotation_deg_per_second.is_some())
                else {
                    if let Some(counts) = &mut feed.summary {
                        counts.incomplete += 1;
                    }
                    if !distance
                        && self
                            .trial
                            .last()
                            .is_some_and(|last| time_ms.is_none_or(|t| t > last))
                    {
                        self.trial.incomplete_motion(time_ms);
                        feed.record(Record::IncompleteMotion { time_ms });
                    }
                    return Ok("null".into());
                };
                let t = sample.time_ms;
                if let Some(last) = feed.last
                    && t <= last
                {
                    if let Some(counts) = &mut feed.summary {
                        if t == last {
                            counts.duplicate += 1;
                        } else {
                            counts.past += 1;
                        }
                    }
                    return Ok("null".into());
                }
                if let Some(counts) = &mut feed.summary {
                    counts.observe(&sample, total);
                }
                let previous = feed.last.replace(t);
                let gap = previous.is_some_and(|last| t - last > GAP_MS);
                if distance {
                    // The owner invalidates distance on the trial gap event.
                    // Never integrate over the gap or count detached inputs.
                    feed.interrupted |= gap;
                    if feed.interrupted {
                        return Ok("null".into());
                    }
                    let state = self.estimator.as_mut().ok_or("missing leg")?;
                    let phase = state.phase;
                    state.step(&sample, None);
                    let estimate = state.snapshot();
                    feed.record(Record::Estimate {
                        sample,
                        received_at_ms: None,
                    });
                    feed.measured(start, false);
                    if phase != state.phase || estimate.arrival_candidate {
                        return Ok(serde_json::json!({"timeMs":t,"estimate":estimate}).to_string());
                    }
                } else {
                    // A background running decision may still be queued on JS.
                    // Use the effective (including assisted) phase before reset.
                    let preserve = feed.keep_gap || (feed.background && self.trial.running());
                    let reset = gap && !preserve;
                    if reset {
                        self.trial = Trial::new();
                        feed.departure = None;
                        feed.offset += feed.history.len();
                        feed.history.clear();
                        feed.record(Record::ResetTrial);
                        if let Some(leg) = &mut feed.leg {
                            leg.departure_ms = None
                        }
                    }
                    // Start on the first complete sample, even while JS is busy.
                    // A delayed context must not reopen this exception after a gap.
                    feed.mid_leg_expired |= gap;
                    if let Some(leg) = &mut feed.leg {
                        if feed.mid_leg_expired {
                            leg.mid_leg_start_ms = None;
                        } else if std::mem::take(&mut feed.start_mid_leg) {
                            leg.mid_leg_start_ms = Some(t);
                        }
                    }
                    if std::mem::take(&mut feed.moving) {
                        self.trial.moving(t);
                        feed.record(Record::Moving { time_ms: t });
                    }
                    let pressure = feed.evidence(t);
                    let calibrating = self.trial.calibrating();
                    let before = self.trial.last();
                    let was_running = self.trial.running();
                    let decision = self.trial.step(sample, feed.magnetic, feed.leg, pressure);
                    feed.record(Record::Motion {
                        sample,
                        leg: feed.leg,
                        magnetic: feed.magnetic,
                        pressure,
                    });
                    feed.measured(start, decision.is_some());
                    let invalid = before.is_some() && self.trial.last().is_none();
                    feed.mid_leg_expired |= invalid;
                    let wake = feed.wake.is_some_and(|deadline| t >= deadline);
                    if wake {
                        feed.wake = None
                    }
                    if previous.is_none()
                        || gap
                        || invalid
                        || wake
                        || decision.is_some()
                        || calibrating != self.trial.calibrating()
                    {
                        let update = serde_json::json!({"timeMs":t,"decision":decision,"gap":gap,"reset":reset,"invalid":invalid,
                            "calibrating":self.trial.calibrating(),"aboveThresholdMs":self.trial.status().1}).to_string();
                        if !self.trial.running() {
                            feed.departure = None;
                        } else if !was_running && decision.is_some() {
                            feed.departure = Some(update.clone());
                        }
                        return Ok(update);
                    }
                }
            }
        }
        Ok("null".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn send(session: &mut Session, input: Value) -> Value {
        let event = json!({"kind":"live","input":input});
        serde_json::from_str(&session.send(&event.to_string()).unwrap()).unwrap()
    }
    fn motion(t: f64) -> Value {
        json!({"op":"motion","distance":false,"data":{
            "acceleration":{"timestamp":t,"x":0,"y":0,"z":0},
            "accelerationIncludingGravity":{"timestamp":t,"x":0,"y":0,"z":9.81},
            "rotationRate":{"timestamp":t,"alpha":0,"beta":0,"gamma":0}
        }})
    }
    #[test]
    fn moving_reports_acceptance_against_the_latest_live_sample() {
        let mut session = Session::default();
        let legacy = r#"{"kind":"moving","timeMs":0}"#;
        assert_eq!(session.send(legacy).unwrap(), "null");
        send(
            &mut session,
            json!({"op":"configure","magnetic":false,"keepGap":false,"moving":false}),
        );
        send(&mut session, motion(1.));
        session.send(r#"{"kind":"stopped","timeMs":1000}"#).unwrap();
        let observed = session.trial.last().unwrap();
        send(&mut session, motion(1.1));
        let moving =
            |time| json!({"kind":"moving","timeMs":time,"reportAccepted":true}).to_string();
        assert_eq!(session.send(&moving(observed)).unwrap(), "false");
        assert!(!session.trial.running());
        let latest = session.trial.last().unwrap();
        assert_eq!(session.send(&moving(latest)).unwrap(), "true");
        assert!(session.trial.running());
    }

    #[test]
    fn live_checkpoints_keep_detector_windows_without_retaining_inputs() {
        let mut trial = Session::default();
        let mut distance = Session::default();
        let leg = r#"{"kind":"leg","leg":{"distanceM":300,"etaSeconds":40}}"#;
        distance.send(leg).unwrap();
        for session in [&mut trial, &mut distance] {
            send(
                session,
                json!({"op":"configure","checkpoint":true,"magnetic":true,"keepGap":true,"moving":false}),
            );
        }
        for i in 0..1500 {
            let mut frame = motion(i as f64 / 10.);
            if (1..=50).contains(&i) {
                for axis in ["acceleration", "accelerationIncludingGravity"] {
                    frame["data"][axis]["x"] = json!(1.);
                }
            }
            send(
                &mut trial,
                json!({"op":"field","timeMs":i*100,"magnitude":42}),
            );
            send(&mut trial, frame.clone());
            frame["distance"] = json!(true);
            send(&mut distance, frame);
        }
        assert_eq!(trial.live.history.capacity(), 0);
        assert_eq!(distance.live.history.capacity(), 0);
        let state = send(&mut trial, json!({"op":"take"}));
        assert_eq!(state["trial"]["frames"].as_array().unwrap().len(), 241);
        assert_eq!(
            state["trial"]["field"]["samples"].as_array().unwrap().len(),
            31
        );
        let mut restored = Session::default();
        let restore = json!({"kind":"restoreImu","state":state}).to_string();
        assert!(distance.send(&restore).is_err());
        restored.send(&restore).unwrap();
        assert_eq!(send(&mut restored, json!({"op":"checkpoint"})), state);
        let state = send(&mut distance, json!({"op":"take"}));
        assert!(state["estimator"]["x"].as_f64().unwrap() > 0.);
        let mut leg_copy = Session::default();
        leg_copy.send(leg).unwrap();
        leg_copy
            .send(&json!({"kind":"restoreImu","state":state}).to_string())
            .unwrap();
        send(
            &mut restored,
            json!({"op":"configure","checkpoint":true,"previousMs":149900,"magnetic":true,"keepGap":true,"moving":false}),
        );
        for i in 1500..1520 {
            let frame = motion(i as f64 / 10.);
            assert_eq!(send(&mut trial, frame.clone()), send(&mut restored, frame));
            let observe = json!({"kind":"observe","periodic":true,"nowMs":i*100}).to_string();
            assert_eq!(distance.send(&observe), leg_copy.send(&observe));
        }
    }

    #[test]
    fn mid_leg_starts_without_assuming_departure_and_expires_on_a_gap() {
        let s = &mut Session::default();
        send(
            s,
            json!({"op":"configure","leg":{"etaSeconds":120},"startMidLeg":true,
            "moving":false,"magnetic":false,"keepGap":true}),
        );
        let mut partial = motion(0.9);
        partial["data"]["rotationRate"] = Value::Null;
        send(s, partial);
        send(s, motion(1.));
        assert_eq!(s.trial.status().0, detector::Phase::Waiting);
        send(s, motion(1.5));
        send(s, motion(2.1));
        send(
            s,
            json!({"op":"context","keepGap":true,"leg":{"midLegStartMs":1000}}),
        );
        send(s, motion(2.2));
        let history = send(s, json!({"op":"take"}));
        let records = history[1].as_array().unwrap();
        assert_eq!(records.len(), 4);
        for (i, record) in records.iter().enumerate() {
            assert_eq!(record["kind"], "motion");
            assert_eq!(
                record["leg"]["midLegStartMs"],
                if i < 2 { json!(1000.) } else { Value::Null }
            );
        }
    }

    #[test]
    fn pending_departure_survives_only_a_background_gap() {
        for background in [true, false] {
            let s = &mut Session::default();
            send(
                s,
                json!({"op":"configure","background":background,"keepGap":false,"moving":false,"magnetic":false}),
            );
            let mut departure = None;
            for i in 0..=20 {
                let mut frame = motion(i as f64 / 10.);
                let x = if i == 0 { 0. } else { 1. };
                frame["data"]["acceleration"]["x"] = json!(x);
                frame["data"]["accelerationIncludingGravity"]["x"] = json!(x);
                let result = send(s, frame);
                if result["decision"]["guardedRestart"] == "running" {
                    departure = Some(i);
                    break;
                }
            }
            let i = departure.expect("expected a running notification");
            // JS has not yet received the running decision or sent its context.
            let result = send(s, motion(i as f64 / 10. + 0.6));
            assert_eq!(result["gap"], true);
            assert_eq!(result["reset"], !background);
            assert_eq!(s.trial.status().0 == detector::Phase::Running, background);
            let history = send(s, json!({"op":"take"}));
            assert_eq!(history[1][0]["kind"] == "resetTrial", !background);
        }
    }

    #[test]
    fn journal_orders_arrival_and_stop_before_the_next_sample() {
        let s = &mut Session::default();
        send(
            s,
            json!({"op":"configure","magnetic":false,"keepGap":false,"moving":false}),
        );
        send(s, motion(1.));
        s.send(r#"{"kind":"applied","comparison":{"observedMs":900,"acceptedMs":1000}}"#)
            .unwrap();
        send(s, motion(1.1));
        s.send(r#"{"kind":"stopped","timeMs":1100}"#).unwrap();
        send(s, motion(1.2));
        let history = send(s, json!({"op":"take"}));
        let records = history[1].as_array().unwrap();
        assert_eq!(
            records
                .iter()
                .map(|v| v["kind"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["motion", "applied", "motion", "stopped", "motion"]
        );
        assert_eq!(records[1]["comparison"]["observedMs"], 900.);
        assert_eq!(records[1]["comparison"]["acceptedMs"], 1000.);
        assert_eq!(records[3]["timeMs"], 1100.);
    }

    #[test]
    fn missing_attitude_keeps_the_run_but_a_missing_gyro_still_breaks_it() {
        for missing_rate in [false, true] {
            let s = &mut Session::default();
            send(
                s,
                json!({"op":"configure","checkpoint":true,"magnetic":false,"keepGap":false,"moving":false}),
            );
            for i in 0..=25 {
                let mut input = motion(i as f64 / 10.);
                input["data"]["acceleration"]["x"] = json!(1.);
                input["data"]["accelerationIncludingGravity"]["x"] = json!(1.);
                if i <= 20 {
                    input["data"]["rotation"] = input["data"]["rotationRate"].clone();
                } else if missing_rate {
                    input["data"]["rotationRate"] = Value::Null;
                }
                send(s, input);
            }
            let next = send(s, motion(2.6));
            let state = send(s, json!({"op":"checkpoint"}));
            if missing_rate {
                assert_eq!(next["reset"], true);
                assert_eq!(state["trial"]["guarded"]["phase"], "waiting");
            } else {
                assert_ne!(next["gap"], true);
                assert_eq!(state["trial"]["guarded"]["phase"], "running");
                assert_eq!(state["trial"]["frames"].as_array().unwrap().len(), 27);
            }
        }
    }

    #[test]
    fn quiet_inputs_do_not_wake_js_or_hide_gaps_and_bad_timestamps() {
        let s = &mut Session::default();
        send(s, json!({"op":"summary","enabled":true}));
        send(s, json!({"op":"metrics","enabled":true}));
        assert_eq!(send(s, motion(1.))["timeMs"], 1000.);
        for t in [1.1, 1.1, 1.] {
            assert!(send(s, motion(t)).is_null());
        }
        let mut missing = motion(1.2);
        missing["data"]["rotationRate"] = Value::Null;
        assert!(send(s, missing).is_null());
        assert_eq!(send(s, json!({"op":"clock"})), 1100.);
        send(s, json!({"op":"context","keepGap":true,"wakeAfterMs":200}));
        assert!(send(s, motion(1.2)).is_null());
        assert_eq!(send(s, motion(1.3))["timeMs"], 1300.);
        let counts = send(s, json!({"op":"summary","enabled":false}));
        assert_eq!(counts["complete"], 4);
        for key in ["duplicate", "past", "incomplete"] {
            assert_eq!(counts[key], 1);
        }
        let result = send(s, motion(2.));
        assert_eq!(result["gap"], true);
        assert_eq!(result["reset"], false);
        assert!(result.get("sample").is_none());
        send(s, json!({"op":"context","keepGap":false}));
        assert!(send(s, motion(2.5)).is_null());
        let cursor = send(s, json!({"op":"cursor"}));
        assert_eq!(send(s, motion(3.1))["reset"], true);
        let history = send(s, json!({"op":"take"}));
        assert_eq!(history[0], cursor);
        assert_eq!(history[1][0]["kind"], "resetTrial");
        assert_eq!(history[1].as_array().unwrap().len(), 2);
        assert_eq!(
            send(s, json!({"op":"metrics","enabled":false}))["durations"]
                .as_array()
                .unwrap()
                .len(),
            7
        );
    }

    #[test]
    fn pressure_is_selected_by_sensor_clock_and_disabled_is_distinct_from_missing() {
        let s = &mut Session::default();
        send(s, json!({"op":"pressure","enabled":false,"samples":[]}));
        send(s, motion(1.));
        send(
            s,
            json!({"op":"pressure","enabled":true,"series":null,"samples":[]}),
        );
        send(s, motion(1.1));
        send(
            s,
            json!({"op":"pressure","enabled":true,"series":42,"samples":[
               {"timeMs":1200,"pressure":1010,"rangeHpa":0.04,"stable":true,"deliveryLagMs":100,"recent":0.02}
            ]}),
        );
        for i in 12..=44 {
            send(s, motion(i as f64 / 10.));
        }
        let records = send(s, json!({"op":"take"}));
        let pressure = |i: usize| &records[1][i]["pressure"];
        assert!(pressure(0).is_null());
        assert!(pressure(1).is_object() && pressure(1)["series"].is_null());
        assert_eq!(pressure(2)["evidence"]["status"], "STABLE");
        assert!(pressure(2)["delivered"].is_null());
        assert_eq!(pressure(3)["delivered"], 0.02);
        assert!(pressure(13)["recent"].is_null());
        assert_eq!(pressure(33)["evidence"]["status"], "STABLE");
        assert_eq!(pressure(34)["evidence"]["status"], "STALE");
    }
}
