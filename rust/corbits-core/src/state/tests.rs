use serde_json::{json, Value};

use super::*;
use crate::event::{parse_event, Event};

/// An event of the run `run_id`, as any test of the crate folds one.
pub(crate) fn event_of(run_id: &str, seq: u64, kind: &str, data: &Value) -> Event {
    let mut event = json!({
        "v": 1, "runId": run_id, "seq": seq, "id": format!("e{seq}"),
        "at": "2026-11-24T10:00:00.000Z", "actor": { "executorId": "x", "lease": 1 },
        "kind": kind, "data": data,
    });
    let uncaused = ["run.started", "intent.", "input."];
    if !uncaused.iter().any(|start| kind.starts_with(start)) {
        event["causationId"] = json!("e1");
    }
    parse_event(event).unwrap()
}

fn event(seq: u64, kind: &str, data: &Value) -> Event {
    event_of("r", seq, kind, data)
}

fn started() -> Value {
    json!({ "directorRef": "a", "trigger": { "type": "manual", "payload": {} } })
}

/// A run that has put something in every view.
fn log() -> Vec<Event> {
    let turn = json!({
        "role": "assistant", "content": [{ "type": "text", "text": "hi" }],
        "at": "2026-11-24T10:00:00.000Z",
    });
    let source = json!({ "sourceId": "s" });
    let usage = json!({ "input": 1, "output": 2, "cacheRead": 0, "cacheWrite": 0, "thinking": 0 });
    let gate = json!({ "gateId": "g", "type": "approval", "request": { "a": 1 } });
    let sidecar = json!({ "ok": true, "output": { "sidecarId": "sc", "publicKey": "k" } });
    let tools = json!({ "ok": true, "output": { "tools": [] } });
    let events = [
        ("run.started", started()),
        (
            "director.resolved",
            json!({ "directorRef": "a", "directorHash": "1" }),
        ),
        ("turn.appended", json!({ "turn": turn })),
        (
            "usage.recorded",
            json!({ "usage": usage, "source": source }),
        ),
        (
            "step.started",
            json!({ "stepId": "s", "attempt": 1, "input": { "ref": "text:" } }),
        ),
        ("gate.opened", gate),
        (
            "timer.set",
            json!({ "timerId": "t", "at": "2026-11-24T11:00:00.000Z" }),
        ),
        ("signal.awaited", json!({ "signalName": "go" })),
        (
            "input.signal",
            json!({ "inputId": "i", "signalName": "stop", "signalId": "x", "payload": 1 }),
        ),
        (
            "child.spawned",
            json!({ "childRunId": "c", "directorRef": "b", "input": { "ref": "text:" } }),
        ),
        (
            "message.sent",
            json!({ "to": "c", "messageId": "m", "message": { "content": "hey" } }),
        ),
        (
            "intent.tools.list",
            json!({ "intentId": "list", "input": {} }),
        ),
        (
            "outcome.tools.list",
            json!({ "intentId": "list", "result": tools }),
        ),
        (
            "intent.isolation.start",
            json!({ "intentId": "start", "input": { "spec": { "image": "i" } } }),
        ),
        (
            "outcome.isolation.start",
            json!({ "intentId": "start", "result": sidecar }),
        ),
        (
            "intent.tools.list",
            json!({ "intentId": "again", "input": {} }),
        ),
    ];
    let numbered = events.iter().zip(1..);
    numbered
        .map(|((kind, data), seq)| event(seq, kind, data))
        .collect()
}

/// Whether two values are held at one place.
fn shares<T>(a: &T, b: &T) -> bool {
    std::ptr::eq(a, b)
}

#[test]
fn a_clone_shares_every_view_and_a_fold_changes_only_its_own() {
    let mut state = fold(&log(), None);
    let before = state.clone();
    assert!(shares(&*before.conversation, &*state.conversation));
    let mut children = before.children.values().zip(state.children.values());
    assert!(children.all(|(a, b)| shares(a, b)));
    let turn = json!({
        "role": "user", "content": [], "at": "2026-11-24T10:00:00.000Z",
    });
    let next = event(state.head + 1, "turn.appended", &json!({ "turn": turn }));
    reduce(&mut state, &next);
    assert_eq!(
        (before.conversation.len(), state.conversation.len()),
        (1, 2)
    );
    assert!(before.usage.resting && !state.usage.resting);
    // The turn itself is still one, and so is every view left alone.
    assert!(shares(&*before.conversation[0], &*state.conversation[0]));
    assert!(shares(&*before.messages, &*state.messages));
    assert!(shares(&*before.status, &*state.status));
}

#[test]
fn a_state_reads_back_from_its_json() {
    let state = fold(&log(), None);
    let written = serde_json::to_value(&state).unwrap();
    for name in ViewName::ALL {
        assert_eq!(name.as_str().parse(), Ok(*name));
        assert_eq!(state.view(*name), written[name.as_str()], "{name}");
        assert_ne!(state.view(*name), RunState::default().view(*name), "{name}");
    }
    let read: RunState = serde_json::from_value(written).unwrap();
    assert_eq!(read, state);
}

#[test]
fn a_second_start_begins_the_status_anew() {
    let cancel = json!({ "inputId": "c", "reason": "stop", "origin": "operator" });
    let mut events = log();
    events.push(event(20, "input.cancel", &cancel));
    events.push(event(21, "run.started", &started()));
    let state = fold(&events, None);
    assert_eq!(state.status.cancel_requested, None);
    assert_eq!(state.status.director_hash, None);
    assert_eq!(state.status.open_gates, 1);
}

#[test]
fn a_child_ended_twice_keeps_what_its_first_end_gave() {
    let ended = |seq, id: &str, end: &Value| {
        let data = json!({ "inputId": id, "childRunId": "c", "end": end });
        event(seq, "input.childEnded", &data)
    };
    let mut events = log();
    let output = json!({ "ref": "text:done" });
    let first = json!({ "status": "completed", "output": output });
    events.push(ended(20, "one", &first));
    events.push(ended(21, "two", &json!({ "status": "cancelled" })));
    let state = fold(&events, None);
    let child = serde_json::to_value(&state.children["c"]).unwrap();
    assert_eq!(
        (&child["status"], &child["output"]),
        (&json!("cancelled"), &output)
    );
}
