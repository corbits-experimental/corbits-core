//! What a node checks before it pushes an input to a run (§3.6).

use serde_json::{json, Value};

use crate::child::NODE_IDS;
use crate::event::decision::GateType;
use crate::event::input::CancelOrigin;
use crate::event::issues;
use crate::event::kind::awaits_input;
use crate::event::shapes::{GateAnswer, Sigs};
use crate::event::{parse_new_input, Failure, Input, NewInput, Payload};
use crate::json::object;
use crate::state::RunState;
use crate::transition::input_id_problem;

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

/// The input a node may push to the run for a caller, or why it may not.
pub fn accept_input(state: &RunState, input: Value) -> Result<NewInput, Failure> {
    if state.is_terminal() {
        let message = format!("run {} has ended", name(state));
        return Err(Failure::new("run-ended", message));
    }
    let payload =
        parse_new_input(input.clone()).map_err(|error| invalid(format!("input: {error}")))?;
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
    let id = payload.input_id().map_or("", |id| id.as_str());
    if let Some(problem) = input_id_problem(&payload.kind(), module, id) {
        return Err(invalid(problem));
    }
    match &payload {
        Payload::Input(Input::Signal(signal)) if awaits_input(&signal.signal_name) => {
            let name = &signal.signal_name;
            return Err(invalid(format!(
                "input.signal named {name}: that name is a module input's kind"
            )));
        }
        Payload::Input(Input::Answer(input)) => {
            check_answer(state, &input.gate_id, &input.answer)?;
        }
        _ => {}
    }
    NewInput::new(input).map_err(|error| invalid(error.to_string()))
}

/// The `input.answer` for a caller's answer to a gate.
pub fn answer_input(
    state: &RunState,
    gate_id: &str,
    answer: &Value,
    input_id: &str,
) -> Result<NewInput, Failure> {
    let read = issues::read::<GateAnswer>(answer.clone());
    let read = read.map_err(|issues| issues.to_string()).and_then(|read| {
        let whole = crate::event::writes_back(answer, &read);
        whole.map(|()| read).map_err(|error| error.to_string())
    });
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
