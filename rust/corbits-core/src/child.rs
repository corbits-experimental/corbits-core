//! The parent-child contract (§3.3): what a node starts a child with, and
//! the inputs only a node makes. Each input's id is fixed by what it is of,
//! in the nodes' partition (`_`), so one pushed again is appended once.

use serde::Serialize;
use serde_json::{json, Value};

use crate::event::input::{CancelInput, ChildEndedInput, TimerInput};
use crate::event::input::{CancelOrigin, ChildEnd, ChildStatus};
use crate::event::kind::{classify, KindOf};
use crate::event::shapes::{Ref, Trigger};
use crate::event::text::{InputId, NonEmpty};
use crate::event::{Id, Input, NewInput};
use crate::fnv::fnv1a64;
use crate::ids::timer_input_id;
use crate::json::object;
use crate::readers::tree_usage;
use crate::state::{ChildView, RunState, RunStatus};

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
    /// The run that spawned the child.
    pub parent_run_id: Id,
    /// The parent's step the child runs for, when it runs for one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    /// The ref the parent handed it, `{ ref }`.
    pub input: &'a Value,
}

/// The link `trigger` carries, or `None` for one no node started a child
/// with: a caller may write any payload under the type.
pub fn child_link(trigger: &Trigger) -> Option<ChildLink<'_>> {
    if trigger.kind.as_str() != PARENT_TRIGGER {
        return None;
    }
    let id = |value: &Value| Id::new(value.as_str()?).ok();
    let payload = &trigger.payload;
    let input = payload.get("input")?;
    input.get("ref")?.as_str()?;
    Some(ChildLink {
        parent_run_id: id(payload.get("parentRunId")?)?,
        step_id: match payload.get("stepId") {
            Some(step) => Some(id(step)?),
            None => None,
        },
        input,
    })
}

/// The link the run was started with, when a parent started it.
pub fn parent_of(state: &RunState) -> Option<ChildLink<'_>> {
    child_link(state.status.trigger.as_ref()?)
}

/// The trigger a node starts a child with.
///
/// # Panics
///
/// Never: the trigger's type is not empty.
pub fn child_trigger(parent: &Id, step_id: Option<&Id>, input: &Ref) -> Trigger {
    let payload = object([
        ("parentRunId", Some(json!(parent))),
        ("stepId", step_id.map(|id| json!(id))),
        ("input", Some(json!(input))),
    ]);
    Trigger {
        kind: NonEmpty::new(PARENT_TRIGGER).expect("a trigger's type is not empty"),
        payload,
    }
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
    node_input(timer_input_id(timer_id), |input_id| {
        Input::Timer(TimerInput {
            input_id,
            timer_id: timer_id.clone(),
        })
    })
}

/// The id of the input that tells a parent its child ended. It hashes the
/// child's, so it keeps to the id length however long the child's is.
pub fn child_end_input_id(child_run_id: &str) -> String {
    format!("{NODE_IDS}child-{}", fnv1a64(child_run_id))
}

/// A child's end, for its parent.
pub fn child_ended(child_run_id: &Id, end: &ChildEnd) -> NewInput {
    node_input(child_end_input_id(child_run_id), |input_id| {
        Input::ChildEnded(ChildEndedInput {
            input_id,
            child_run_id: child_run_id.clone(),
            end: end.clone(),
        })
    })
}

/// A parent's cancel, for its child: a run has one parent, so one id does.
pub fn child_cancel(parent_run_id: &Id) -> NewInput {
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

/// The input a parent asked for in place of the cancel, where the director of
/// the child whose state is `child` declares the module it is of: only that
/// module knows what to do with it. Its id is as fixed as the cancel's, in the
/// module's own part.
pub fn child_input(view: &ChildView, child: &RunState) -> Option<NewInput> {
    let asked = view.cancel_input.as_ref()?;
    let KindOf::Module { module, .. } = classify(&asked.kind) else {
        return None;
    };
    let id = format!("{module}:{NODE_IDS}cancel");
    let input = json!({ "kind": asked.kind, "data": { "inputId": id, "data": asked.data } });
    NewInput::new(input).ok().filter(|_| child.declares(module))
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

#[cfg(test)]
mod tests {
    use super::*;

    fn trigger(payload: &Value) -> Trigger {
        serde_json::from_value(json!({ "type": PARENT_TRIGGER, "payload": payload })).unwrap()
    }

    #[test]
    fn a_link_is_read_whole_or_not_at_all() {
        let parent = Id::new("run-1").unwrap();
        let step = Id::new("s1").unwrap();
        let input: Ref = serde_json::from_value(json!({ "ref": "text:in" })).unwrap();
        let made = child_trigger(&parent, Some(&step), &input);
        let link = child_link(&made).unwrap();
        assert_eq!((link.parent_run_id, link.step_id), (parent, Some(step)));

        let input = json!({ "ref": "text:in" });
        let wrong_step = json!({ "parentRunId": "run-1", "stepId": "a b", "input": input });
        assert_eq!(child_link(&trigger(&wrong_step)), None);
        let no_ref = json!({ "parentRunId": "run-1", "input": { "ref": 1 } });
        assert_eq!(child_link(&trigger(&no_ref)), None);
    }
}
