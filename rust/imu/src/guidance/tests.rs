use crate::Session;
use serde_json::{Value, json};

fn send(session: &mut Session, event: Value) -> Value {
    serde_json::from_str(&session.send(&event.to_string()).unwrap()).unwrap()
}

fn act(session: &mut Session, epoch: u64, at: u64, action: Value) -> Value {
    let op = &action["op"];
    let payload = if action.as_object().unwrap().len() == 1 {
        &Value::Null
    } else {
        &action
    };
    send(session, json!(["guidance", [epoch, at, [op, payload]]]))
}

fn route() -> Value {
    json!({
        "op":"route", "arrived":true, "position":{"id":1,"index":0},
        "route":{"direction":"INBOUND","bound":{"id":1,"index":2}}
    })
}

#[test]
fn incremental_updates_distinguish_stale_events_from_a_missing_checkpoint() {
    let mut session = Session::default();
    let first = send(
        &mut session,
        json!(["guidance", [0, 100, ["route", route()], 0]]),
    );
    assert_eq!(first["changes"]["epoch"], 1);
    assert_eq!(first["changes"]["position"], json!({"id":1,"index":0}));
    let visit = send(
        &mut session,
        json!([
            "guidance",
            [
                1,
                150,
                ["visit", [[1, 0], null, "gps", 123.5, false, true]],
                1
            ]
        ]),
    );
    assert_eq!(visit["changes"]["epoch"], 2);
    assert_eq!(visit["changes"]["visit"]["timestamp"], 123.5);
    assert!(visit["changes"].get("route").is_none());
    assert!(visit["changes"].get("position").is_none());

    // A bad baseline must not apply the action, even if the event is current.
    assert!(
        session
            .send(r#"["guidance",[2,160,["end",null],1]]"#)
            .is_err()
    );
    let stale = send(
        &mut session,
        json!(["guidance", [1, 170, ["end", null], 2]]),
    );
    assert_eq!(stale["result"][0], "stale");
    assert_eq!(stale.get("changes"), Some(&Value::Null));
    assert_eq!(stale["notices"], json!([]));

    let manual = send(
        &mut session,
        json!(["guidance", [2, 180, ["manual", {
        "observedAt":180, "position":[1,2], "arrived":false
    }], 2]]),
    );
    assert_eq!(manual["changes"]["epoch"], 3);
    assert_eq!(manual["changes"]["manualAt"], 180.);
    assert_eq!(manual["changes"]["position"]["index"], 2);
    assert_eq!(manual["changes"].get("visit"), Some(&Value::Null));
    assert!(manual["changes"].get("route").is_none());
}

#[test]
fn applying_the_end_update_to_a_populated_checkpoint_clears_every_field() {
    let mut session = Session::default();
    let station = json!({"id":1,"index":2});
    let mut saved = json!({
        "epoch":9,
        "route":route()["route"],
        "position":station,
        "arrived":true,
        "approach":station,
        "visit":{"station":station,"origin":null,"timestamp":120,"source":"imu"},
        "departure":{"target":station,"observedAt":110,"approaching":true,"ambiguous":false},
        "manualAt":100,
        "lastArrival":{"id":1,"at":120},
        "outside":{"key":"imu:1:120","timestamp":130,"distance":90},
        "direction":{"next":1,"previous":370,"nearest":50,"increases":5,"warning":"loop"},
        "notified":{"approach":1,"arrival":1,"wrong":1}
    });
    send(&mut session, json!(["restoreGuidance", saved]));
    let end = send(
        &mut session,
        json!(["guidance", [9, 140, ["end", null], 9]]),
    );
    for (key, value) in end["changes"].as_object().unwrap() {
        saved[key] = value.clone();
    }
    let expected = super::History {
        epoch: 10,
        ..Default::default()
    };
    assert_eq!(saved, json!(expected));
}

#[test]
fn pending_eta_uses_monotonic_time_and_cannot_cross_a_ride_boundary() {
    let mut session = Session::default();
    act(&mut session, 0, 100, route());
    let departure = act(
        &mut session,
        1,
        200,
        json!({
            "op":"departure", "origin":{"id":1,"index":0}, "target":{"id":2,"index":1},
            "active":false, "arrived":true, "eligible":true, "observedAt":200,
            "previous":false, "sameSchedule":false
        }),
    );
    assert_eq!(departure["state"]["epoch"], 2);
    let eta = |clock| {
        json!({
            "op":"eta", "target":{"id":2,"index":1}, "current":true,
            "departureMs":3000, "seconds":120, "clockMs":clock, "blocked":false, "gps":false
        })
    };
    let waiting = act(&mut session, 2, 900_000, eta(74_999));
    assert_eq!(waiting["reason"], "waiting-for-eta");
    assert_eq!(waiting["wakeAt"], 75_000.);

    let mut restored = Session::default();
    send(&mut restored, json!(["restoreGuidance", waiting["state"]]));
    let approach = act(&mut restored, 2, 1000, eta(75_000));
    assert_eq!(approach["reason"], "eta-approach");
    assert_eq!(approach["state"]["departure"]["approaching"], true);
    assert_eq!(approach["state"]["approach"], json!({"id":2,"index":1}));

    act(&mut session, 2, 900_001, json!({"op":"end"}));
    let restarted = act(&mut session, 3, 900_002, route());
    let late = act(&mut session, 2, 900_003, eta(75_000));
    assert_eq!(late["reason"], "stale");
    assert_eq!(late["state"], restarted["state"]);
    assert_eq!(late["notices"], json!([]));
}

#[test]
fn invalid_inputs_and_read_only_queries_preserve_the_visit_and_its_origin() {
    let mut session = Session::default();
    act(&mut session, 0, 100, route());
    let visit = act(
        &mut session,
        1,
        200,
        json!({
            "op":"visit","station":{"id":1,"index":2},"origin":{"id":2,"index":1},
            "timestamp":150,"source":"imu","sameVisit":false,"arrived":true
        }),
    );
    let point = json!({"latitude":35.0,"longitude":139.0});
    let coverage = send(
        &mut session,
        json!(["rideQuery", ["coverage", {
                "op":"coverage","point":point,"accuracy":200,"stations":[point,null]
        }]]),
    );
    assert!(coverage.is_null());
    assert!(session.send(r#"["restoreGuidance",{}]"#).is_err());
    assert!(session.send(r#"["guidance",[2,310,["fix",{}]]]"#).is_err());
    assert!(session.send(r#"["rideQuery",["coverage",{}]]"#).is_err());
    let stale = act(&mut session, 1, 300, json!({"op":"end"}));
    assert_eq!(stale["state"], visit["state"]);
    assert_eq!(stale["state"]["visit"]["station"]["index"], 2);
    assert_eq!(stale["state"]["visit"]["origin"]["index"], 1);
}
