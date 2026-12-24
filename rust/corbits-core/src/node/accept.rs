//! What a node checks before it pushes an input to a run (§3.6).

use serde_json::{json, Value};

use crate::blobs::{stored_form, value_entries};
use crate::child::NODE_IDS;
use crate::event::decision::GateType;
use crate::event::input::CancelOrigin;
use crate::event::kind::signal_name_problem;
use crate::event::number::{read_integers, write_doubles};
use crate::event::shapes::{GateAnswer, Sigs};
use crate::event::{parse_new_input, Failure, Input, NewInput, Payload};
use crate::json::object;
use crate::state::RunState;
use crate::transition::input_id_problem;
use crate::wire_shapes::closed;

fn invalid(message: impl Into<String>) -> Failure {
    Failure::new("invalid-request", message)
}

fn name(state: &RunState) -> &str {
    let id = state.status.run_id.as_ref();
    id.map_or("(none)", |id| id.as_str())
}

/// What of an input only a node may push.
fn node_owned(payload: &Payload) -> Option<String> {
    let owned = match payload {
        Payload::Input(Input::Timer(_)) => "an input.timer",
        Payload::Input(Input::ChildEnded(_)) => "a child's end",
        Payload::Input(Input::Cancel(cancel)) if cancel.origin == CancelOrigin::Parent => {
            "a parent's cancel"
        }
        Payload::Input(Input::Message(input)) if input.message.from_run_id.is_some() => {
            "a message with a fromRunId"
        }
        _ => {
            let id = payload.input_id()?;
            return id.starts_with(NODE_IDS).then(|| format!("input id {id}"));
        }
    };
    Some(owned.into())
}

fn check_answer(state: &RunState, gate_id: &str, answer: &GateAnswer) -> Result<(), Failure> {
    let open = state
        .gates
        .iter()
        .find(|open| *open.gate.gate_id == *gate_id);
    let Some(open) = open else {
        let message = format!("no open gate {gate_id} on run {}", name(state));
        return Err(Failure::new("not-found", message));
    };
    match open.gate.gate_type {
        GateType::Approval if answer.decision.is_none() => Err(invalid(format!(
            "gate {gate_id} is an approval gate: answer it with a decision, \"approved\" or \"denied\""
        ))),
        GateType::Answer if answer.content.is_none() => Err(invalid(format!(
            "gate {gate_id} is an answer gate: answer it with content, the result it waits for"
        ))),
        _ => Ok(()),
    }
}

/// Why the `blobs` a caller sent with an input cannot stand. An entry with
/// no media type says a value left the input for a blob, which only the
/// node's own spilling does: from a caller it would name a value the run
/// may not hold, and no executor could take the input.
fn blobs_problem(input: &Value) -> Option<String> {
    if let Some(entry) = value_entries(input).first() {
        return Some(format!(
            "blobs names a value at {} with no mediaType: send the value in its place, and the node moves it to a blob if it is large",
            entry.path
        ));
    }
    stored_form(input)
}

/// The input as an event holds it, its numbers as JavaScript reads them, so
/// what the inbox holds is what an executor appends.
fn normalised(mut input: Value) -> Value {
    read_integers(&mut input);
    write_doubles(&mut input);
    input
}

/// The input a node may push to the run for a caller, or why it may not.
/// `input` is `{ kind, data, blobs? }` as the caller sent it; its `blobs`
/// may list bytes the run holds, never a spilled value.
///
/// # Errors
///
/// A [`Failure`] whose code says why: `run-ended`, `invalid-request`,
/// `unknown-module`, or `not-found` for an answer to a gate that is not open.
pub fn accept_input(state: &RunState, input: Value) -> Result<NewInput, Failure> {
    if state.is_terminal() {
        let message = format!("run {} has ended", name(state));
        return Err(Failure::new("run-ended", message));
    }
    let payload = parse_new_input(input.clone())
        .map_err(|error| invalid(format!("input: {error}")))?
        .payload;
    let input = normalised(input);
    if let Some(problem) = blobs_problem(&input) {
        return Err(invalid(format!("input: {problem}")));
    }
    let module = match &payload {
        Payload::ModuleInput(input) => Some(input.module.as_str()),
        _ => None,
    };
    // Before an executor resolves the director no one knows its modules.
    if let (Some(module), Some(_)) = (module, &state.status.director_hash) {
        let mut declared = state.status.modules.iter().flatten();
        if !declared.any(|held| held.name.as_str() == module) {
            let message = format!("run {} declares no module {module}", name(state));
            return Err(Failure::new("unknown-module", message));
        }
    }
    if let Some(owned) = node_owned(&payload) {
        return Err(invalid(format!("{owned} is the node's to push")));
    }
    if let Some(problem) = input_id_problem(&payload) {
        return Err(invalid(problem));
    }
    match &payload {
        Payload::Input(Input::Signal(signal)) => {
            if let Some(problem) = signal_name_problem(&signal.signal_name) {
                return Err(invalid(problem));
            }
        }
        Payload::Input(Input::Answer(input)) => {
            check_answer(state, &input.gate_id, &input.answer)?;
        }
        _ => {}
    }
    NewInput::new(input).map_err(|error| invalid(error.to_string()))
}

/// The `input.answer` for a caller's answer to a gate.
///
/// # Errors
///
/// `run-ended`, `not-found` when no such gate is open, and `invalid-request`
/// when `answer` is no [`GateAnswer`] or does not fit the gate's type.
pub fn answer_input(
    state: &RunState,
    gate_id: &str,
    answer: &Value,
    input_id: &str,
) -> Result<NewInput, Failure> {
    let read = closed::<GateAnswer>(answer.clone());
    // An ended run and a closed gate are said first, whatever was answered.
    let answer = match read {
        Ok(_) => answer.clone(),
        Err(issues) if !state.is_terminal() && state.gate_is_open(gate_id) => {
            return Err(invalid(format!("answer: {issues}")));
        }
        Err(_) => json!({}),
    };
    let data = json!({ "inputId": input_id, "gateId": gate_id, "answer": answer });
    accept_input(state, json!({ "kind": "input.answer", "data": data }))
}

/// The operator's `input.cancel`.
///
/// # Errors
///
/// `invalid-request` for an empty reason or an input id that is not the
/// caller's to use, and `run-ended`.
pub fn cancel_input(
    state: &RunState,
    reason: &str,
    principal: Option<&str>,
    sigs: Option<&Sigs>,
    input_id: &str,
) -> Result<NewInput, Failure> {
    if reason.is_empty() {
        return Err(invalid("reason must be non-empty"));
    }
    let data = object([
        ("inputId", Some(json!(input_id))),
        ("reason", Some(json!(reason))),
        ("origin", Some(json!("operator"))),
        ("principal", principal.map(|principal| json!(principal))),
        ("sigs", sigs.map(|sigs| json!(sigs))),
    ]);
    accept_input(state, json!({ "kind": "input.cancel", "data": data }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(payload: &Value, blobs: Option<Value>) -> Value {
        let data = json!({
            "inputId": "i1", "signalName": "note", "signalId": "i1", "payload": payload,
        });
        object([
            ("kind", Some(json!("input.signal"))),
            ("data", Some(data)),
            ("blobs", blobs),
        ])
    }

    fn accepted(input: Value) -> Result<NewInput, Failure> {
        accept_input(&RunState::default(), input)
    }

    #[test]
    fn a_value_only_the_node_spills_is_not_a_callers_to_name() {
        let blob = format!("sha256-{}", "0".repeat(64));
        for path in ["/signalName", "/payload", "/x"] {
            let blobs = json!([{ "path": path, "blob": blob, "size": 7 }]);
            let refused = accepted(signal(&json!({}), Some(blobs))).unwrap_err();
            assert_eq!(refused.code(), Some("invalid-request"), "{path}");
        }
        let spelt = json!([{ "path": "/payload", "blob": blob, "size": 7.0 }]);
        assert!(accepted(signal(&json!({}), Some(spelt))).is_err());
        let bytes = json!({ "path": "/x", "blob": blob, "size": 7, "mediaType": "a/b" });
        let refused = accepted(signal(&json!({}), Some(json!([bytes]))));
        assert_eq!(refused.unwrap_err().code(), Some("invalid-request"));
        let listed = json!({ "path": "/payload", "blob": blob, "size": 7, "mediaType": "a/b" });
        assert!(accepted(signal(&json!({}), Some(json!([listed])))).is_ok());
        let twice = accepted(signal(&json!({}), Some(json!([listed, listed]))));
        assert!(twice.is_err());
    }

    #[test]
    fn numbers_are_queued_as_an_event_writes_them() {
        let payload: Value =
            serde_json::from_str(r#"{"a":1.0,"b":9007199254740993,"c":0.5}"#).unwrap();
        let input = accepted(signal(&payload, None)).unwrap();
        assert_eq!(
            input.data()["payload"].to_string(),
            r#"{"a":1,"b":9007199254740992,"c":0.5}"#
        );
        let Payload::Input(read) = input.payload().unwrap() else {
            panic!("an input");
        };
        assert_eq!(read.data(), *input.data());
    }
}
