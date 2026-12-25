//! Where a run of a workflow stands, read from its log alone: of a run of
//! any language's SDK, with none of its code.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::format::{attempt_of, call_id, doubted, module, undo_id, undone_by, Held, NAME};
use super::gave::{answer_gave, child_gave};
use super::known::{Known, Place};
use super::record::Record;
use crate::event::{Decision, Event, Failure, Id, Input, Payload};
use crate::misfit::Problem;
use crate::modules::{reduce_with, Module};
use crate::state::views::{StepPhase, StepView};
use crate::state::{RunState, RunStatus};

/// How far a run has come.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum Phase {
    /// It goes on.
    Running,
    /// Its code no longer fits its log, and it waits for code that does, or for
    /// a person.
    Parked,
    /// Its function failed or was stopped, and what it did is being undone.
    Undoing,
    /// The run ended.
    Ended,
}

/// Where a workflow's run stands, as its log says.
///
/// ```
/// use corbits_core::testing::TestRun;
/// use corbits_core::workflow::{Phase, Reading};
/// use corbits_core::{tool, Failure, Flow, Workflow};
///
/// /// Charges the card.
/// #[tool]
/// async fn charge(cents: u32) -> Result<(), Failure> { Ok(()) }
///
/// /// Pays it back.
/// #[tool]
/// async fn refund(cents: u32) -> Result<(), Failure> { Ok(()) }
///
/// async fn order(flow: Flow, cents: u32) -> Result<String, Failure> {
///     flow.call(charge { cents }).undo(|_| refund { cents }).await?;
///     flow.message().await
/// }
///
/// let order = Workflow::new("shop/order", "1", order).tools([charge::tool(), refund::tool()]);
/// let mut run = TestRun::start(order, 40);
/// run.tool_replies(charge::TOOL, ());
/// run.cancel("the shop closes");
///
/// // A cancel undoes nothing, so this is left to do by hand.
/// let reading = Reading::of(run.events())?;
/// assert_eq!(reading.phase, Phase::Ended);
/// assert_eq!(reading.owed, ["charge"]);
/// # Ok::<(), Failure>(())
/// ```
#[derive(Clone, Debug, PartialEq, Serialize)]
#[non_exhaustive]
pub struct Reading {
    /// How far it has come.
    pub phase: Phase,
    /// Why it is parked, when it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<Problem>,
    /// Why its function is over, when it did not complete.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// The steps it waits for, in the order begun, the undos after them.
    pub waiting: Vec<String>,
    /// The steps that had an effect, or may have had, which nothing took
    /// back, the last begun first: what is left to do by hand after a cancel,
    /// or after a run failed as `not-undone`, or completed without an undo it
    /// had asked for.
    pub owed: Vec<String>,
    /// The steps that are over while a call or a child of theirs has not
    /// ended, so it may have its effect yet.
    pub unanswered: Vec<String>,
    /// The steps that hold something this release cannot read, in the order
    /// begun. The rest of the reading leaves them out.
    pub unread: Vec<String>,
    /// The steps nobody knows of whether they had their effect, or had it
    /// twice: an attempt of theirs timed out, or was interrupted, or was a
    /// child that was cut off.
    pub doubted: Vec<String>,
}

impl Reading {
    /// Reads the run of this log, such as what
    /// [`Run::events`](crate::Run::events) gives.
    ///
    /// # Errors
    ///
    /// `no-durable-module` for a run of any other director, `module-version`
    /// for one in a format this release does not read, `blobs-absent` for one
    /// of which what it noted beside its steps was erased, though not what a
    /// stop said, `unread` for one
    /// where that lacks what is read from it, and
    /// `director-error` for events that are no run's log.
    pub fn of(log: &[Event]) -> Result<Self, Failure> {
        let mut state = RunState::default();
        let durable = module();
        for event in log {
            // The step that took a stop holds what it said. The module, which
            // makes nothing of it, would be lost at one that was erased.
            let is_stop =
                matches!(&event.payload, Payload::ModuleInput(input) if input.is(super::STOP));
            let held: &[&dyn Module] = if is_stop { &[] } else { &[&*durable] };
            reduce_with(&mut state, held, event)
                .map_err(|why| Failure::new("director-error", why.to_string()))?;
        }
        Held::of_a_workflow(&state)?;
        let known = Known::of(&state)?;
        let held = &known.held;
        let live = state.status.status == RunStatus::Running;
        let is_parked = held.parked_at(&state).is_some();
        let phase = match () {
            () if !live => Phase::Ended,
            () if held.ended.is_some() => Phase::Undoing,
            () if is_parked => Phase::Parked,
            () => Phase::Running,
        };
        let problem = held.problem.clone().filter(|_| phase == Phase::Parked);
        let steps = state.steps.iter();
        let steps = steps.map(|(id, step)| (known.place(id), id, step));
        let mut steps: Vec<_> = steps.filter(|(at, ..)| *at != Place::Unread).collect();
        steps.sort_unstable_by_key(|(at, id, _)| (*at, *id));
        let (over, open): (Vec<_>, Vec<_>) = steps
            .into_iter()
            .partition(|(.., step)| step.phase.is_settled());
        let unanswered = unanswered(&state);
        let over = over.into_iter().filter(|(.., step)| unanswered(step));
        let open = open.into_iter().filter(|_| live);
        let log = Told::by(log);
        Ok(Self {
            phase,
            problem,
            error: held.ended.clone(),
            waiting: open.map(|(_, step, _)| step.to_string()).collect(),
            owed: (known.begun.iter().rev())
                .filter(|step| {
                    let is_undone = state.step_phase(&undo_id(step)) == Some(StepPhase::Completed);
                    let owed = state.steps.get(step).zip(known.record(step));
                    owed.is_some_and(|(view, record)| is_owed(&state, held, view, record))
                        && (!is_undone || log.undone_too_early.contains(step.as_str()))
                })
                .map(Id::to_string)
                .collect(),
            unanswered: over.map(|(_, step, _)| step.to_string()).collect(),
            unread: (log.begun.into_iter())
                .filter(|step| known.unread.contains(*step))
                .map(Id::to_string)
                .collect(),
            doubted: doubted(&state.modules[NAME].state),
        })
    }
}

/// What the log tells that its state does not.
struct Told<'a> {
    /// Every step, in the order first begun.
    begun: Vec<&'a Id>,
    /// The steps one of whose calls, or whose child, gave an output once
    /// their undo had begun: it cannot have taken that back.
    undone_too_early: HashSet<&'a str>,
}

impl<'a> Told<'a> {
    fn by(log: &'a [Event]) -> Self {
        let mut begun = Vec::new();
        // The step of each call and child, by its id.
        let mut steps: HashMap<String, &'a str> = HashMap::new();
        let mut undone: HashSet<&'a str> = HashSet::new();
        let mut undone_too_early = HashSet::new();
        let mut gave = |of: &str, steps: &HashMap<String, &'a str>, undone: &HashSet<&'a str>| {
            if let Some(step) = steps.get(of).filter(|step| undone.contains(*step)) {
                undone_too_early.insert(*step);
            }
        };
        for event in log {
            match &event.payload {
                Payload::Decision(Decision::StepStarted(started)) => {
                    let (step, nth) = (&started.step_id, started.attempt.get());
                    steps.insert(call_id(step, nth).into_string(), step);
                    undone.extend(undone_by(step));
                    if nth == 1 {
                        begun.push(step);
                    }
                }
                Payload::Decision(Decision::ChildSpawned(child)) => {
                    if let Some(step) = &child.step_id {
                        steps.insert(child.child_run_id.to_string(), step);
                    }
                }
                Payload::Input(Input::ChildEnded(ended)) if child_gave(ended).is_ok() => {
                    gave(&ended.child_run_id, &steps, &undone);
                }
                Payload::Outcome(outcome)
                    if answer_gave(outcome).is_some_and(|gave| gave.is_ok()) =>
                {
                    gave(&outcome.intent_id, &steps, &undone);
                }
                _ => {}
            }
        }
        Self {
            begun,
            undone_too_early,
        }
    }
}

/// Tells whether a call of any attempt of a step, or a child of it, has not
/// answered yet.
fn unanswered(state: &RunState) -> impl Fn(&StepView) -> bool {
    let mut calls: HashMap<String, Vec<u64>> = HashMap::new();
    for call in state.in_flight.iter() {
        if let Some((step, nth)) = attempt_of(&call.intent().intent_id) {
            calls.entry(step.into()).or_default().push(nth);
        }
    }
    let children = state.children.values();
    let live = children.filter(|child| child.status.is_none());
    let parents: HashSet<Id> = live.filter_map(|child| child.step_id.clone()).collect();
    move |step| {
        let calls = calls.get(step.step_id.as_str());
        parents.contains(&step.step_id)
            || calls.is_some_and(|calls| calls.iter().any(|nth| *nth <= step.attempt))
    }
}

/// Whether the step had its effect, or may have had, and has an undo. A
/// function that completed has accepted what it was handed, so of its run
/// only a step it was not handed counts, one that an earlier attempt may
/// have done twice, or one it asked the undo of and did not get it.
pub(super) fn is_owed(state: &RunState, held: &Held, step: &StepView, record: &Record) -> bool {
    if record.undo.is_none() {
        return false;
    }
    if held.doubted.contains(step.step_id.as_str()) {
        return true;
    }
    let status = state.status.status;
    match step.phase {
        StepPhase::Completed => {
            let undo = state.step_phase(&undo_id(&step.step_id));
            status != RunStatus::Completed || undo.is_some_and(|undo| undo != StepPhase::Completed)
        }
        StepPhase::Failed => false,
        _ if !record.what.has_effect() => false,
        StepPhase::Cancelled => true,
        _ => status != RunStatus::Running,
    }
}
