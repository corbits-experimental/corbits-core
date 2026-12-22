//! What a node owes its runs (§3.2, §3.3): the children to start, the
//! inputs to push and the inputs to take back.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::child::{
    child_cancel, child_ended, child_trigger, end_of, parent_of, timer_input, TO_PARENT,
};
use crate::event::decision::{NonZero, RunStarted};
use crate::event::{Id, IsoTime, Name, NewInput};
use crate::json::object;
use crate::readers::children_to_look_up;
use crate::state::{ChildView, RunState};
use crate::time::instant_ms;

/// A run to start: its id and its `run.started`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDuty {
    pub run_id: Id,
    #[serde(flatten)]
    pub started: RunStarted,
}

/// An input to push. `not_before` is when it is due, and `replaces` that
/// one already queued under its id gives way to it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushDuty {
    pub run_id: Id,
    pub input: NewInput,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<IsoTime>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub replaces: bool,
}

impl PushDuty {
    fn now(run_id: Id, input: NewInput) -> Self {
        Self {
            run_id,
            input,
            not_before: None,
            replaces: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AckDuty {
    pub run_id: Id,
    pub input_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct NodeDuties {
    pub start: Vec<StartDuty>,
    pub push: Vec<PushDuty>,
    pub ack: Vec<AckDuty>,
}

/// A child's id names a run its parent did not start: another run took it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("child run {child} of {parent} exists under another parent or director")]
pub struct ChildTaken {
    child: Id,
    parent: String,
}

fn child_start(parent: &RunState, parent_run_id: &str, child: &ChildView) -> StartDuty {
    let trigger = child_trigger(parent_run_id, child.step_id.as_ref(), &child.input);
    let text = |hash: &String| crate::event::text::NonEmpty::new(hash).ok();
    StartDuty {
        run_id: child.child_run_id.clone(),
        started: RunStarted {
            director_ref: Name::new(&child.director_ref).expect("read from a child.spawned"),
            trigger: serde_json::from_value(trigger).expect("a node's trigger has its shape"),
            director_hash: child.director_hash.as_ref().and_then(text),
            principal: parent.status.principal.clone(),
            sigs: None,
            labels: parent.status.labels.clone(),
            pool: child.pool.clone(),
            schedule_to_start_ms: child.schedule_to_start_ms.and_then(NonZero::new),
        },
    }
}

/// The messages `sender` sent to `to` that the receiver has not recorded.
fn messages_to(sender: &RunState, to: &str, receiver: (&Id, &RunState)) -> Vec<PushDuty> {
    let (run_id, state) = receiver;
    let owed = sender.messages.iter();
    owed.filter(|sent| *sent.to == *to && !state.input_ids.has(&sent.message_id))
        .map(|sent| {
            let mut message = json!(sent.message);
            message["fromRunId"] = json!(sender.status.run_id);
            let data = object([
                ("inputId", Some(json!(sent.message_id))),
                ("message", Some(message)),
                (
                    "principal",
                    sender.status.principal.as_ref().map(|p| json!(p)),
                ),
            ]);
            let input = json!({ "kind": "input.message", "data": data });
            let input = NewInput::new(input).expect("a message sent has an id");
            PushDuty::now(run_id.clone(), input)
        })
        .collect()
}

/// What a node owes between one parent and one of its children, whose
/// state is `None` until it has a log.
fn child_duties(
    parent: &RunState,
    parent_run_id: &Id,
    child: &ChildView,
    state: Option<&RunState>,
    duties: &mut NodeDuties,
) -> Result<(), ChildTaken> {
    let ended = parent.is_terminal();
    let child_run_id = &child.child_run_id;
    let Some(state) = state.filter(|state| state.head > 0) else {
        if !ended {
            duties.start.push(child_start(parent, parent_run_id, child));
        }
        return Ok(());
    };
    let link = parent_of(state).filter(|link| {
        link.step_id == child.step_id.as_deref()
            && state.status.director_ref.as_ref() == Some(&child.director_ref)
    });
    let Some(link) = link else {
        return Err(ChildTaken {
            child: child_run_id.clone(),
            parent: parent_run_id.to_string(),
        });
    };
    // A fork of the parent spawned the same child: it is the other's.
    if link.parent_run_id != parent_run_id.as_str() {
        return Ok(());
    }
    if !ended {
        let up = messages_to(state, TO_PARENT, (parent_run_id, parent));
        duties.push.extend(up);
        if !state.is_terminal() {
            let down = messages_to(parent, child_run_id, (child_run_id, state));
            duties.push.extend(down);
        }
    }
    if let Some(end) = end_of(state) {
        let input = child_ended(child_run_id, &end);
        if !ended && !parent.input_ids.has(input.input_id()) {
            let duty = PushDuty::now(parent_run_id.clone(), input);
            duties.push.push(duty);
        }
        return Ok(());
    }
    let cancel = child_cancel(parent_run_id);
    let owed = child.cancel_requested || ended;
    if owed && !state.input_ids.has(cancel.input_id()) {
        let duty = PushDuty::now(child_run_id.clone(), cancel);
        duties.push.push(duty);
    }
    Ok(())
}

/// Everything a node owes for `run`, from its state and those of its
/// parent and children, which `lookup` gives.
pub fn node_duties<'a>(
    run: &RunState,
    lookup: impl Fn(&str) -> Option<&'a RunState>,
) -> Result<NodeDuties, ChildTaken> {
    let mut duties = NodeDuties::default();
    let Some(run_id) = &run.status.run_id else {
        return Ok(duties);
    };
    for id in children_to_look_up(run) {
        child_duties(run, run_id, &run.children[id], lookup(id), &mut duties)?;
    }
    if let Some(parent_run_id) = run.parent_run_id() {
        let parent = lookup(parent_run_id);
        let view = parent.and_then(|parent| Some((parent, parent.children.get(run_id)?)));
        if let (Some((parent, view)), Ok(id)) = (view, Id::new(parent_run_id)) {
            child_duties(parent, &id, view, Some(run), &mut duties)?;
        }
    }
    let unfired = run.timers.iter().filter(|timer| !timer.fired);
    if run.is_terminal() {
        duties.ack.extend(unfired.map(|timer| AckDuty {
            run_id: run_id.clone(),
            input_id: timer_input(&timer.timer_id).input_id().to_string(),
        }));
    } else {
        duties.push.extend(unfired.map(|timer| PushDuty {
            not_before: Some(timer.at.clone()),
            replaces: true,
            ..PushDuty::now(run_id.clone(), timer_input(&timer.timer_id))
        }));
    }
    Ok(duties)
}

/// The owed pushes to make now, and when the next is due.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPlan {
    pub push: Vec<PushDuty>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_at: Option<IsoTime>,
}

/// Which of `owed` to push at `now`, for a node that keeps its own timers;
/// one that has no clock pushes them all with when each is due, for an
/// inbox that holds them back.
pub fn push_plan(owed: Vec<PushDuty>, now: Option<i64>) -> PushPlan {
    let Some(now) = now else {
        return PushPlan {
            push: owed,
            next_at: None,
        };
    };
    let (mut push, mut later) = (Vec::new(), Vec::new());
    for mut duty in owed {
        match duty.not_before.take() {
            Some(at) if instant_ms(&at) > now => later.push(at),
            _ => push.push(duty),
        }
    }
    PushPlan {
        push,
        next_at: later.into_iter().min_by_key(instant_ms),
    }
}

/// An input as a driver acks it.
pub fn is_same_input(a: &Value, b: &Value) -> bool {
    a["kind"] == b["kind"] && a["data"]["inputId"] == b["data"]["inputId"]
}
