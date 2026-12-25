//! How a function is ended, by itself or from outside, and what it did is
//! undone: from the log alone, whatever the function now is.

use std::collections::HashSet;
use std::num::NonZeroU64;

use serde_json::{json, Value};

use super::book::Book;
use super::format::{id, undo_id, undone_by, CHANGED, STOP_STEP};
use super::known::is_erased;
use super::reading::is_owed;
use super::record::Record;
use super::refused::{nests_deeper, DEEPEST};
use crate::director::{Cause, Command};
use crate::event::classed::Received;
use crate::event::decision::{GateRef, StepCompleted, StepStarted};
use crate::event::shapes::ApprovalDecision;
use crate::event::{Decision, Failure, Id, Input, InputId};
use crate::json::jcs;
use crate::refs::{json_ref, ref_value};
use crate::state::views::{ChildView, StepPhase};
use crate::transition::UNSERVED_CODES;

/// The code of a run that ended with an undo of its own not made.
pub(crate) const NOT_UNDONE: &str = "not-undone";

/// An input that ends the function.
pub(super) struct Stopped {
    why: Failure,
    /// In the words of whoever ended it.
    reason: Option<String>,
    input_id: InputId,
    said: Value,
}

/// Whether the cause ends the function: a stop, or a denial at a gate the run
/// is parked at.
pub(super) fn stopped(cause: &Cause, parked_at: &[Id]) -> Option<Stopped> {
    match cause.input()? {
        Received::Module(input) if input.is(super::STOP) => {
            let reason = input.data["reason"].as_str();
            Some(Stopped {
                why: Failure::new("stopped", reason.unwrap_or("the run was asked to stop")),
                reason: reason.map(Into::into),
                input_id: input.input_id.clone(),
                said: input.data.clone(),
            })
        }
        Received::Kernel(Input::Answer(answered)) if parked_at.contains(&answered.gate_id) => {
            // Only one that says so ends it, for what it did is then undone.
            if answered.answer.decision != Some(ApprovalDecision::Denied) {
                return None;
            }
            let reason = answered.answer.reason.as_deref();
            Some(Stopped {
                why: Failure::new(CHANGED, reason.unwrap_or("its function changed")),
                reason: reason.map(Into::into),
                input_id: answered.input_id.clone(),
                said: json!(answered.answer),
            })
        }
        _ => None,
    }
}

/// An error as one a workflow may end its run with. It always has a code, for
/// whoever reads the run to branch on. A child its node gave up on ended with
/// one that only a node may give.
pub(super) fn own(mut why: Failure) -> Failure {
    let code = why.code().unwrap_or("threw");
    let is_nodes = UNSERVED_CODES.contains(&code);
    why.code = Some(if is_nodes { "child-failed" } else { code }.into());
    why
}

impl Book<'_> {
    pub fn unpark(&mut self, gate_id: Id) {
        self.append(Decision::GateCleared(GateRef { gate_id }));
    }

    /// A stop, or a denial at the gate, is a step of the run that took the
    /// input: it is what the open steps lose to.
    pub fn take_stop(&mut self, stopped: Stopped) {
        let step = id(STOP_STEP);
        self.append(Decision::StepStarted(StepStarted {
            step_id: step.clone(),
            attempt: NonZeroU64::MIN,
            input: json_ref(&json!({ "stop": {} })),
        }));
        let output = json_ref(&stopped.said);
        self.append(Decision::StepCompleted(StepCompleted {
            input_id: Some(stopped.input_id),
            ..StepCompleted::new(step.clone(), NonZeroU64::MIN, output)
        }));
        self.end_with(stopped.why, stopped.reason.as_deref(), Some(&step));
    }

    /// The function is over. An undo at work is left at it: it is owed as
    /// much now as when a step asked for it. One that cannot be read is let
    /// go, for nobody can say what it waits for or would do again. A child is told the `reason` that
    /// was given for it, or else the code alone: a function of its own may
    /// branch on what it is told.
    pub fn end_with(&mut self, why: Failure, reason: Option<&str>, by: Option<&Id>) {
        let why = own(why);
        let told = reason.or(why.code()).map(ToString::to_string);
        for step in self.known.open() {
            if undone_by(&step).is_none() || self.known.record(&step).is_none() {
                self.let_go(&step, by, told.as_deref());
            }
        }
        self.end(why);
        let parents = self.stopping();
        if parents.is_empty() {
            return;
        }
        for step in self.known.begun.clone() {
            let limit = self.record(&step).and_then(|record| record.timeout_ms);
            if let (true, Some(limit)) = (parents.contains(&step), limit) {
                let at = self.after(limit);
                self.set_timer(&format!("quiet-{step}"), at);
            }
        }
    }

    /// The steps a child of which was asked to stop, as the function was
    /// over, and has not ended.
    fn stopping(&self) -> HashSet<Id> {
        let children = self.state.children.values();
        let live = children.filter(|c| c.cancel_input.is_some() && c.status.is_none());
        live.filter_map(|child| child.step_id.clone()).collect()
    }

    /// What the cause means for a child that was asked to stop: it ended, or
    /// its step's time limit has passed, and it is cancelled.
    pub fn hear_stopped(&mut self) {
        let Some(Received::Kernel(input)) = self.cause.input() else {
            return;
        };
        let children = self.state.children.values();
        let mut asked = children.filter(|child| child.cancel_input.is_some());
        let quiet = |child: &ChildView| {
            let step = child.step_id.as_deref().unwrap_or_default();
            format!("quiet-{step}")
        };
        match input {
            Input::ChildEnded(ended) => {
                let timer = asked.find(|child| child.child_run_id == ended.child_run_id);
                if let Some(timer) = timer.map(quiet) {
                    self.clear_timer(&timer);
                }
            }
            Input::Timer(fired) => {
                let live = asked.filter(|child| child.status.is_none());
                let late = live.filter(|child| *quiet(child) == *fired.timer_id);
                let late: Vec<Id> = late.map(|child| child.child_run_id.clone()).collect();
                for child in late {
                    self.cancel_child(child, None);
                }
            }
            _ => {}
        }
    }

    /// The step begun last whose undo is owed and was not begun yet. What is
    /// owed stays so once the function is over, so each is looked at once.
    fn next_owed(&mut self) -> Option<Id> {
        loop {
            let nth = self.known.begun.len().checked_sub(self.known.undone + 1)?;
            let step = &self.known.begun[nth];
            if !self.known.is_undo_begun(step) && self.is_undo_owed(step) {
                return Some(step.clone());
            }
            self.known.undone += 1;
        }
    }

    pub fn is_undo_owed(&self, step: &str) -> bool {
        let owed = self.step(step).zip(self.known.record(step));
        owed.is_some_and(|(view, record)| is_owed(&self.state, &self.known.held, view, record))
    }

    /// Lets go of the steps still open that cannot be read, in the log of an
    /// engine that left them so or could read them.
    fn let_go_unread(&mut self, why: &Failure) {
        let unread = self.known.open_unread();
        if unread.is_empty() {
            return;
        }
        let stop = self.step(STOP_STEP);
        let by = stop.map(|stop| stop.step_id.clone());
        let by = by.or_else(|| self.known.last().cloned());
        let said = stop.and_then(|stop| stop.output.as_ref()).map(ref_value);
        let reason = said.as_ref().and_then(|said| said["reason"].as_str());
        let told = reason.or(why.code()).map(ToString::to_string);
        for step in unread {
            self.let_go(&step, by.as_ref(), told.as_deref());
        }
    }

    /// Runs the undos the log owes, the last step begun first, one at a time,
    /// then fails the run.
    pub fn unwind(&mut self) {
        let Some(why) = self.known.held.ended.clone() else {
            return;
        };
        self.let_go_unread(&why);
        if !self.stopping().is_empty() {
            return;
        }
        while self.known.working.is_empty() {
            let Some(step) = self.next_owed() else {
                let error = self.with_what_is_left(why);
                self.commands.push(Command::Fail { error });
                return;
            };
            self.begin_undo(&step);
            if !self.known.is_undo_begun(&step) {
                return;
            }
            // One that failed at once leaves the next to be undone.
        }
    }

    /// The error a run whose undos are over fails with. An undo that was
    /// tried and did not do it leaves its step to be undone by hand: that it
    /// was begun says that it was owed, though the doubt or the record that
    /// said so cannot be read. The step begun last is named first, and those
    /// that cannot be read after the others.
    fn with_what_is_left(&self, why: Failure) -> Failure {
        let steps = self.state.steps.values();
        let left = steps.filter(|step| step.phase != StepPhase::Completed);
        let left = left.filter_map(|step| undone_by(&step.step_id));
        let mut left: Vec<&str> = left.collect();
        left.sort_by_key(|step| self.known.place(&undo_id(step)));
        if left.is_empty() {
            return why;
        }
        let message = format!("{}; not undone: {}", why.message, left.join(", "));
        Failure::new(NOT_UNDONE, message)
    }

    /// The undo of a step as it is sent, which is also what its own record
    /// holds: with the step's output where it is asked for and known, and
    /// where the undo has room for it.
    pub fn undo_of(&self, step: &Id, undo: &Record) -> Value {
        let output = undo.output_as.as_ref().and_then(|_| self.output_of(step));
        // The deepest it may nest lies one within what is sent.
        let output = output.filter(|output| !nests_deeper(output, DEEPEST - 1));
        undo.as_undo(output)
    }

    /// What the step gave, when that is one value. Two that differ may be
    /// two effects, and naming one would hide the other, and so may one that
    /// could not be recorded, or was erased.
    fn output_of(&self, step: &Id) -> Option<Value> {
        let late = self.known.held.late.get(step.as_str());
        let own = self.step(step);
        let own = own.filter(|view| view.phase == StepPhase::Completed);
        let own = own.map(|view| {
            let output = view.output.as_ref().map_or(Value::Null, ref_value);
            Some(output).filter(|_| !is_erased(view))
        });
        let mut gave = late.into_iter().flatten().cloned().chain(own);
        let first = gave.next()??;
        let written = jcs(&first);
        gave.all(|other| other.is_some_and(|other| jcs(&other) == written))
            .then_some(first)
    }
}
