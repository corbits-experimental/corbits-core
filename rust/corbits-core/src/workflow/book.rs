//! The steps of a run in one decision: the state its log folds to, and what
//! the decision writes, which that state follows at once. Nothing in it
//! depends on what the function now is.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::carried::Carried;
use super::format::{id, Kept, Parked, NAME};
use super::known::{Known, Left};
use super::record::Record;
use crate::director::{apply_decision, Cause, Command};
use crate::event::decision::{TimerRef, TimerSet};
use crate::event::{Decision, Failure, Id, IsoTime, Issued};
use crate::misfit::Problem;
use crate::refs::ref_value;
use crate::state::views::{ChildView, StepPhase, StepView};
use crate::state::RunState;
use crate::time::{instant_ms, iso_ms};

/// What a step gave, or how it failed.
pub(super) type Gave = Result<Value, Failure>;

pub(super) struct Book<'a> {
    pub cause: &'a Cause,
    /// What the workflow has, for a step to be sent to.
    pub carried: Arc<Carried>,
    pub state: RunState,
    pub known: Known,
    /// The hash a park of this decision says the run came from.
    origin: Option<String>,
    pub commands: Vec<Command>,
    /// The function's steps that settled for good in this decision, in the
    /// order they did.
    pub settled: Vec<Id>,
    /// The steps begun whose answer was there already, in the order begun.
    pub ready: VecDeque<Id>,
    /// The steps whose state the decision changed, and what it wrote of the
    /// module.
    touched: Vec<Id>,
    notes: Vec<(String, Value)>,
}

impl<'a> Book<'a> {
    pub fn new(state: &RunState, known: Known, cause: &'a Cause, carried: Carried) -> Self {
        Self {
            cause,
            carried: Arc::new(carried),
            state: state.clone(),
            known,
            origin: None,
            commands: Vec::new(),
            settled: Vec::new(),
            ready: VecDeque::new(),
            touched: Vec::new(),
            notes: Vec::new(),
        }
    }

    /// What was decided, and how it leaves the run that stood at `before`.
    pub fn finish(self, before: &RunState) -> (Vec<Command>, Known, Left) {
        let mut touched = self.touched;
        touched.sort_unstable();
        touched.dedup();
        let written = self.commands.len();
        let left = Left::new(before, written, &self.state, &touched, self.notes);
        (self.commands, self.known, left)
    }

    pub fn now(&self) -> &'a IsoTime {
        self.cause.at()
    }

    pub fn append(&mut self, decision: Decision) {
        apply_decision(&mut self.state, decision.clone(), self.cause.at());
        self.commands.push(Command::Append(decision));
    }

    /// Appends what becomes of a step.
    pub fn append_of(&mut self, step: &Id, decision: Decision) {
        self.append(decision);
        self.touched.push(step.clone());
        if let Some(view) = self.state.steps.get(step) {
            self.known.moved(view);
        }
    }

    pub fn issue(&mut self, intent_id: &Id, input: Issued) {
        self.known.calls(intent_id);
        let intent_id = Some(intent_id.clone());
        self.commands.push(Command::Issue { input, intent_id });
    }

    pub fn call_op(&mut self, intent_id: &Id, call: Command) {
        self.known.calls(intent_id);
        self.commands.push(call);
    }

    fn note(&mut self, name: &str, data: Value) {
        self.notes.push((name.into(), data.clone()));
        self.commands.push(Command::ModuleEvent {
            module: NAME.into(),
            name: name.into(),
            data,
        });
    }

    pub fn keep(&mut self, kept: Kept) {
        self.note("kept", json!(kept));
        self.known.held.kept.push_back(kept);
    }

    /// Of a step's attempts in doubt, the first says so.
    pub fn doubt(&mut self, step: &Id) {
        if self.known.held.doubted.insert(step.to_string()) {
            self.note("doubted", json!({ "step": step }));
        }
    }

    /// `None` is an output there was, that no event can hold.
    pub fn keep_late(&mut self, step: &Id, output: Option<Value>) {
        let mut said = json!({ "step": step });
        if let Some(output) = &output {
            said["output"] = output.clone();
        }
        self.note("late", said);
        let late = &mut self.known.held.late;
        late.entry(step.to_string()).or_default().push(output);
    }

    /// Notes the hash the run last went on under, where that is another than
    /// it is under now. Under the version that parked it, it never went on, so
    /// a park that ends hands on what it said: two bad deploys do not hide the
    /// good one. The gate it is parked at says so, and not the record of the
    /// park, which can be erased.
    pub fn note_origin(&mut self, gate: Option<&Id>) {
        let status = &self.state.status;
        let hash = if let Some(gate) = gate {
            let mut gates = self.state.gates.iter().map(|open| &open.gate);
            let park = gates.find(|open| open.gate_id == *gate);
            let park = park.and_then(|open| open.parked.as_ref());
            park.map(|park| &*park.went_on_hash)
        } else {
            // Later decisions under a version come after one it went on in.
            let is_new = status.moved_at == Some(self.state.head);
            status.previous_hash.as_deref().filter(|_| is_new)
        };
        let hash = hash.filter(|hash| Some(*hash) != status.director_hash.as_deref());
        self.origin = hash.map(Into::into);
    }

    pub fn note_parked(&mut self, problem: Problem, seen: u64) {
        let parked = Parked {
            problem,
            seen,
            director_hash: (self.state.status.director_hash.clone()).unwrap_or_default(),
            was: self.origin.clone(),
        };
        self.note("parked", json!(parked));
        self.known.held.parked = Some(parked);
        self.known.held.parks += 1;
    }

    pub fn end(&mut self, error: Failure) {
        self.note("ended", json!({ "error": error }));
        self.known.held.ended = Some(error);
    }

    /// The function is over: it failed, was stopped or was denied.
    pub fn is_ended(&self) -> bool {
        self.known.held.ended.is_some()
    }

    pub fn step(&self, step: &str) -> Option<&StepView> {
        self.state.steps.get(step)
    }

    pub fn attempt(&self, step: &str) -> u64 {
        self.step(step).map_or(0, |step| step.attempt)
    }

    pub fn record(&self, step: &str) -> Option<Arc<Record>> {
        self.known.record(step).cloned()
    }

    /// What the step came to, once it did.
    pub fn answer(&self, step: &str) -> Option<Gave> {
        let view = self.step(step)?;
        match view.phase {
            StepPhase::Completed => Some(Ok(view.output.as_ref().map_or(Value::Null, ref_value))),
            StepPhase::Failed => Some(Err(view.error.clone()?)),
            _ => None,
        }
    }

    /// Whether the step is there and has not settled.
    pub fn is_open(&self, step: &str) -> bool {
        (self.state.step_phase(step)).is_some_and(|phase| !phase.is_settled())
    }

    /// The step's id where it is at work on this very attempt.
    pub fn at_attempt(&self, step: &str, attempt: u64, phase: StepPhase) -> Option<Id> {
        let view = self.step(step)?;
        let is_at_it = view.phase == phase && view.attempt == attempt;
        is_at_it.then(|| view.step_id.clone())
    }

    /// The first step at work that `is` holds for.
    pub fn running(&self, is: impl Fn(&Id, &Record) -> bool) -> Option<Id> {
        let working = self.known.working.iter();
        let mut found =
            working.filter_map(|((_, id), record)| is(id, record.as_deref()?).then_some(id));
        found
            .find(|id| self.state.step_phase(id) == Some(StepPhase::Running))
            .cloned()
    }

    /// The children of the step's attempts, in the order spawned.
    pub fn children<'b>(&'b self, step: &'b str) -> impl Iterator<Item = &'b ChildView> + 'b {
        let ids = self.known.children(step).iter();
        ids.filter_map(|id| self.state.children.get(id))
    }

    /// Whether a call of any attempt of the step, or a child of it, has not
    /// answered yet.
    pub fn is_unanswered(&self, step: &str) -> bool {
        self.known.has_calls(step, self.attempt(step))
            || self.children(step).any(|child| child.status.is_none())
    }

    pub fn after(&self, ms: u64) -> IsoTime {
        let now = instant_ms(self.now()).unwrap_or_default();
        let wait = i64::try_from(ms).unwrap_or(i64::MAX);
        iso_ms(now.saturating_add(wait))
    }

    pub fn set_timer(&mut self, timer: &str, at: IsoTime) {
        let timer_id = id(timer);
        self.known.sets_timer(&timer_id);
        self.append(Decision::TimerSet(TimerSet { timer_id, at }));
    }

    pub fn clear_timer(&mut self, timer: &str) {
        // Of most there is none, and the state has all of them in one list.
        if !self.known.has_timer(timer) {
            return;
        }
        let pending = self.state.timer(timer).filter(|timer| !timer.fired);
        if let Some(timer_id) = pending.map(|timer| timer.timer_id.clone()) {
            self.append(Decision::TimerCleared(TimerRef { timer_id }));
            self.known.clears_timer(timer);
        }
    }
}

/// A wait as the log holds it, in whole milliseconds, or `None` for one that
/// has a part of one. One of more than there are is refused as too long.
pub(super) fn millis(wait: Duration) -> Option<u64> {
    let Ok(ms) = u64::try_from(wait.as_millis()) else {
        return Some(u64::MAX);
    };
    let is_whole = wait.subsec_nanos().is_multiple_of(1_000_000);
    is_whole.then_some(ms)
}
