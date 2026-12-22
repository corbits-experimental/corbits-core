//! The parent-child contract (§3.3): what a node starts a child with, and
//! the inputs only a node makes. Each input's id is fixed by what it is of,
//! in the nodes' partition (`_`), so one pushed again is appended once.

use serde::Serialize;
use serde_json::{json, Value};

use crate::event::input::{CancelInput, TimerInput};
use crate::event::input::{CancelOrigin, ChildEnd, ChildStatus};
use crate::event::shapes::{Ref, Trigger};
use crate::event::text::InputId;
use crate::event::{Id, Input, NewInput};
use crate::fnv::fnv1a64;
use crate::json::object;
use crate::readers::tree_usage;
use crate::state::{RunState, RunStatus};

/// The trigger type a node starts a child with, and only it (§3.1).
pub const PARENT_TRIGGER: &str = "parent";

/// What opens every id only a node makes.
pub const NODE_IDS: char = '_';

/// `message.sent`'s `to` for the run's parent.
pub const TO_PARENT: &str = "parent";

/// The link a child's trigger carries.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildLink<'a> {
    pub parent_run_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_id: Option<&'a str>,
    pub input: Value,
}

/// The link `trigger` carries, or `None` for one no node started a child
/// with: a caller may write any payload under the type.
pub fn child_link(trigger: &Trigger) -> Option<ChildLink<'_>> {
    if trigger.kind.as_str() != PARENT_TRIGGER {
        return None;
    }
    let id = |value: &'_ Value| value.as_str().is_some_and(|id| Id::new(id).is_ok());
    let payload = &trigger.payload;
    let step = payload.get("stepId");
    let fits = payload.get("parentRunId").is_some_and(id)
        && step.is_none_or(id)
        && payload.pointer("/input/ref").is_some_and(Value::is_string);
    fits.then(|| ChildLink {
        parent_run_id: payload["parentRunId"].as_str().unwrap_or_default(),
        step_id: step.and_then(Value::as_str),
        input: payload["input"].clone(),
    })
}

/// The link the run was started with, when a parent started it.
pub fn parent_of(state: &RunState) -> Option<ChildLink<'_>> {
    child_link(state.status.trigger.as_ref()?)
}

/// The trigger a node starts a child with.
pub fn child_trigger(parent: &str, step_id: Option<&Id>, input: &Ref) -> Value {
    let payload = object([
        ("parentRunId", Some(json!(parent))),
        ("stepId", step_id.map(|id| json!(id))),
        ("input", Some(json!(input))),
    ]);
    json!({ "type": PARENT_TRIGGER, "payload": payload })
}

/// How a child whose state is `state` ended, or `None` while it runs.
pub fn end_of(state: &RunState) -> Option<ChildEnd> {
    let status = match state.status.status {
        RunStatus::Completed => ChildStatus::Completed,
        RunStatus::Failed => ChildStatus::Failed,
        RunStatus::Cancelled => ChildStatus::Cancelled,
        RunStatus::Pending | RunStatus::Running => return None,
    };
    let usage = tree_usage(state);
    Some(ChildEnd {
        status,
        output: state.status.output.clone(),
        error: state.status.error.clone(),
        usage: (!usage.is_empty()).then_some(usage),
    })
}

/// # Panics
///
/// Never: every id made here is non-empty, and every input has one.
fn node_input(id: String, input: impl FnOnce(InputId) -> Input) -> NewInput {
    let input = input(InputId::new(id).expect("a node's input id is not empty"));
    let value = json!({ "kind": input.kind(), "data": input.data() });
    NewInput::new(value).expect("a node's input has a kind and an id")
}

/// The input that fires timer `timer_id`.
pub fn timer_input(timer_id: &Id) -> NewInput {
    node_input(crate::transition::timer_input_id(timer_id), |input_id| {
        Input::Timer(TimerInput {
            input_id,
            timer_id: timer_id.clone(),
        })
    })
}

/// A child's end, for its parent. The id hashes the child's, so it keeps to
/// the id length however long the child's is.
///
/// # Panics
///
/// Never: the input has a kind and an id.
pub fn child_ended(child_run_id: &str, end: &ChildEnd) -> NewInput {
    let input_id = format!("{NODE_IDS}child-{}", fnv1a64(child_run_id));
    let data = json!({ "inputId": input_id, "childRunId": child_run_id, "end": end });
    NewInput::new(json!({ "kind": "input.childEnded", "data": data }))
        .expect("a node's input has a kind and an id")
}

/// A parent's cancel, for its child: a run has one parent, so one id does.
pub fn child_cancel(parent_run_id: &str) -> NewInput {
    node_input(format!("{NODE_IDS}cancel"), |input_id| {
        Input::Cancel(CancelInput {
            input_id,
            reason: format!("parent {parent_run_id} cancelled"),
            origin: CancelOrigin::Parent,
            principal: None,
            sigs: None,
        })
    })
}

/// Whether a pulled input fires a timer the run no longer waits on: it was
/// cleared or never set, or the run has ended (§3.2).
pub fn is_stale_firing(state: &RunState, input: &NewInput) -> bool {
    if input.kind() != "input.timer" {
        return false;
    }
    let timer = input.data()["timerId"].as_str().unwrap_or_default();
    state.is_terminal() || state.timer(timer).is_none_or(|timer| timer.fired)
}

/// Whether a pulled input leaves no record: one the log holds, or a firing
/// the run no longer waits on. It is acked and nothing is appended.
pub fn is_unrecorded(state: &RunState, input: &NewInput) -> bool {
    state.input_ids.has(input.input_id()) || is_stale_firing(state, input)
}
