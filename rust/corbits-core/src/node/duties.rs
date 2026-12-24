//! What a node owes its runs (§3.2, §3.3): the children to start, the
//! inputs to push and the inputs to take back.

use std::num::NonZeroU64;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::child::{
    child_cancel, child_ended, child_input, child_trigger, end_of, parent_of, timer_input,
    TO_PARENT,
};
use crate::event::decision::RunStarted;
use crate::event::{Id, InputId, IsoTime, NewInput};
use crate::json::object;
use crate::readers::children_to_look_up;
use crate::state::{ChildView, RunState};
use crate::time::instant_ms;

/// A run to start: its id and its `run.started`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDuty {
    /// The run to start.
    pub run_id: Id,
    /// The data of its first event.
    #[serde(flatten)]
    pub started: RunStarted,
}

/// An input to push.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushDuty {
    /// The run that takes it.
    pub run_id: Id,
    /// The input.
    pub input: NewInput,
    /// When it is due, at once when `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<IsoTime>,
    /// Whether one already queued under its id gives way to it.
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

/// An input to take back out of a run's queue: a timer's, once its run has
/// ended.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AckDuty {
    /// The run whose queue holds it.
    pub run_id: Id,
    /// The input.
    pub input_id: InputId,
}

/// What a node owes a run. Each duty may be done twice, and stays owed
/// until the log of the run it reaches shows it done.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct NodeDuties {
    /// The children to start.
    pub start: Vec<StartDuty>,
    /// The inputs to push, in this order: a run reads what another sent it
    /// in the order sent.
    pub push: Vec<PushDuty>,
    /// The inputs to take back.
    pub ack: Vec<AckDuty>,
}

/// A child's id names a run its parent did not start: another run took it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("child run {child} of {parent} exists under another parent or director")]
pub struct ChildTaken {
    child: Id,
    parent: Id,
}

impl ChildTaken {
    /// The child's id, which another run has.
    pub fn child(&self) -> &Id {
        &self.child
    }

    /// The run that spawned it.
    pub fn parent(&self) -> &Id {
        &self.parent
    }
}

fn child_start(parent: &RunState, parent_run_id: &Id, child: &ChildView) -> StartDuty {
    let trigger = child_trigger(parent_run_id, child.step_id.as_ref(), &child.input);
    StartDuty {
        run_id: child.child_run_id.clone(),
        started: RunStarted {
            director_ref: child.director_ref.clone(),
            trigger,
            director_hash: child.director_hash.clone(),
            principal: parent.status.principal.clone(),
            sigs: None,
            labels: parent.status.labels.clone(),
            pool: child.pool.clone(),
            schedule_to_start_ms: child.schedule_to_start_ms.and_then(NonZeroU64::new),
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
        link.step_id == child.step_id
            && state.status.director_ref.as_ref() == Some(&child.director_ref)
    });
    let Some(link) = link else {
        return Err(ChildTaken {
            child: child_run_id.clone(),
            parent: parent_run_id.clone(),
        });
    };
    // A fork of the parent spawned the same child: it is the other's.
    if link.parent_run_id != *parent_run_id {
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
    // No child outlives its parent: a live child is cancelled when its parent
    // asks, and when its parent ends, asked or not. A parent that goes on may
    // have asked for an input in the cancel's place.
    if !child.cancel_requested && !ended {
        return Ok(());
    }
    let asked = child_input(child, state).filter(|_| !ended);
    let input = asked.unwrap_or_else(|| child_cancel(parent_run_id));
    if !state.input_ids.has(input.input_id()) {
        let duty = PushDuty::now(child_run_id.clone(), input);
        duties.push.push(duty);
    }
    Ok(())
}

/// Everything a node owes for `run`, from its state and those of its
/// parent and children, which `lookup` gives.
///
/// # Errors
///
/// When a child's id names a run another run started, which only its
/// operator can put right.
///
/// # Panics
///
/// Never: a message in a run's state has the id its input takes.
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
        let parent = lookup(&parent_run_id);
        let view = parent.and_then(|parent| Some((parent, parent.children.get(run_id)?)));
        if let Some((parent, view)) = view {
            child_duties(parent, &parent_run_id, view, Some(run), &mut duties)?;
        }
    }
    let unfired = run.timers.iter().filter(|timer| !timer.fired);
    if run.is_terminal() {
        duties.ack.extend(unfired.map(|timer| AckDuty {
            run_id: run_id.clone(),
            input_id: timer_input(&timer.timer_id).input_id().clone(),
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
    /// The pushes to make, in order.
    pub push: Vec<PushDuty>,
    /// When the next one left out is due.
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
            Some(at) if instant_ms(&at).is_none_or(|at| at > now) => later.push(at),
            _ => push.push(duty),
        }
    }
    PushPlan {
        push,
        next_at: later
            .into_iter()
            .min_by_key(|at| instant_ms(at).unwrap_or(i64::MAX)),
    }
}
