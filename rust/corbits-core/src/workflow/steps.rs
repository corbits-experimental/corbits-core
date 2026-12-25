//! A step's life: begun, settled, tried again or let go. All of it is read
//! from the step's record, so it is the same whatever the function now is.

use std::num::NonZeroU64;
use std::sync::Arc;

use serde_json::{json, Value};

use super::book::Book;
use super::format::{id, is_doubtful, undo_id, undone_by, Stop, STOP};
use super::gave::Gave;
use super::known::is_erased;
use super::record::{Record, Retry, What};
use crate::event::decision::{
    ChildCancelRequested, GateRef, StepAttemptScheduled, StepBy, StepCompleted, StepFailed,
    StepStarted, StopInput,
};
use crate::event::shapes::Ref;
use crate::event::text::ModuleInputKind;
use crate::event::{Decision, Failure, Id, InputId};
use crate::refs::json_ref;
use crate::state::views::StepPhase;

/// The longest wait before an attempt.
const DAY: u64 = 86_400_000;

fn nth(attempt: u64) -> NonZeroU64 {
    NonZeroU64::new(attempt).unwrap_or(NonZeroU64::MIN)
}

/// Whether another attempt follows: the cases of `durable.retry.when`.
fn is_tried_again<'r>(
    record: &'r Record,
    why: &Failure,
    attempt: u64,
    is_in_doubt: bool,
) -> Option<&'r Retry> {
    let retry = record.retry.as_ref()?;
    let is_refused = attempt >= retry.attempts || !retry.takes(why.code());
    let again = match why.retryable {
        _ if is_refused => false,
        // Nobody knows what it did, which is no failure of its own.
        _ if is_in_doubt => record.idempotent,
        retryable => retryable != Some(false),
    };
    again.then_some(retry)
}

/// How long attempt `next` waits: twice as long as the one before it, up to
/// the longest, and no less than was asked for.
fn wait_before(next: u64, retry: &Retry, why: &Failure) -> u64 {
    let doublings = u32::try_from(next.saturating_sub(2)).unwrap_or(u32::MAX);
    let factor = 2_u64.checked_pow(doublings).unwrap_or(u64::MAX);
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "from 0 to a day"
    )]
    let asked = why.retry_after_ms.map_or(0, |ms| ms.get().ceil() as u64);
    let longest = retry.max_backoff_ms.unwrap_or(DAY);
    let backoff = retry.backoff_ms.saturating_mul(factor).min(longest);
    backoff.max(asked).min(DAY)
}

impl Book<'_> {
    fn start(&mut self, step: &Id, attempt: u64, input: Ref) {
        let started = Decision::StepStarted(StepStarted {
            step_id: step.clone(),
            attempt: nth(attempt),
            input,
        });
        self.append_of(step, started);
    }

    fn begin(&mut self, step: &Id, record: Record, input: Ref) {
        let record = Arc::new(record);
        self.known.begins(step, record.clone());
        self.start(step, 1, input);
        self.go(step, &record, 1);
    }

    /// Begins a step of the function's own.
    pub fn begin_own(&mut self, step: &Id, mut record: Record) {
        record.n = Some(self.known.begun.len() as u64 + 1);
        let input = json_ref(&json!(record));
        self.begin(step, record, input);
    }

    /// Begins the attempt whose time has come, unless nobody can tell what
    /// it is of.
    pub fn begin_again(&mut self, step: &Id) {
        let Some(view) = self.step(step) else { return };
        let attempt = view.attempt;
        if let (Some(input), Some(record)) = (view.input.clone(), self.record(step)) {
            self.start(step, attempt, input);
            self.go(step, &record, attempt);
        }
    }

    /// Sets the attempt to work, and has its answer looked for where that is
    /// there already.
    fn go(&mut self, step: &Id, record: &Record, attempt: u64) {
        // The function is refused what this code lacks. One that comes due
        // was begun by other code, and the next to be deployed may have it.
        if let Err(why) = self.carried.check_due(record) {
            return self.settle(step, Err(why), None);
        }
        let waits = self.perform(step, record, attempt);
        let waits = match record.what.undoes() {
            Some(undone) => self.await_undo(undone),
            None => waits,
        };
        if !waits {
            self.ready.push_back(step.clone());
        }
    }

    /// Has the undo of a step made, unless it is or need not be. `false`
    /// where a step that awaits it has its answer at once.
    fn await_undo(&mut self, step: &str) -> bool {
        let undo = undo_id(step);
        if self.step(&undo).is_some() {
            return self.is_open(&undo);
        }
        if !self.is_undo_owed(step) {
            return false;
        }
        let step = id(step);
        self.begin_undo(&step);
        // One that failed at once has nobody to wait for.
        self.step(&undo).is_none() || self.is_open(&undo)
    }

    /// Begins the undos that steps await and that need wait no longer. Only
    /// what `heard` is of has changed, but in a run not looked at before.
    pub fn begin_awaited(&mut self, heard: Option<&str>) {
        let undone = if self.known.is_new {
            self.known.awaited()
        } else {
            let heard = heard.filter(|step| self.known.awaiting(step).len() > 0);
            heard.map(Into::into).into_iter().collect()
        };
        for step in undone {
            if self.step(&undo_id(&step)).is_none() {
                let step = self.step(&step).map(|view| view.step_id.clone());
                if let Some(step) = step {
                    self.begin_undo(&step);
                }
            }
        }
    }

    /// Begins the undo of a step once none of its calls is at work any more.
    pub fn begin_undo(&mut self, step: &Id) {
        let record = self.record(step);
        let Some(undo) = record.as_ref().and_then(|record| record.undo.as_deref()) else {
            return;
        };
        if self.is_quiet(step, record.as_ref().and_then(|record| record.timeout_ms)) {
            let undoes = undo_id(step);
            let input = json_ref(&self.undo_of(step, undo));
            if let Some(undo) = Record::of(&undoes, &input) {
                self.begin(&undoes, undo, input);
            }
        }
    }

    /// Whether no call of the step is still at work, or its own time limit
    /// has passed once more. The timer for that is set the first time it is
    /// asked.
    fn is_quiet(&mut self, step: &Id, limit: Option<u64>) -> bool {
        let timer = format!("quiet-{step}");
        if !self.is_unanswered(step) {
            self.clear_timer(&timer);
            return true;
        }
        if self.known.has_timer(&timer) {
            return self.state.timer(&timer).is_some_and(|timer| timer.fired);
        }
        if let Some(limit) = limit {
            let at = self.after(limit);
            self.set_timer(&timer, at);
        }
        false
    }

    /// The step's attempt has its answer.
    pub fn settle(&mut self, step: &Id, gave: Gave, input_id: Option<InputId>) {
        let value = match gave {
            Ok(value) => value,
            Err(why) => {
                let is_in_doubt = is_doubtful(&why);
                return self.fail(step, why, is_in_doubt);
            }
        };
        self.release(step, None);
        if let Some(taken) = &input_id {
            let kept = &mut self.known.held.kept;
            kept.retain(|kept| kept.input_id != **taken);
        }
        let output = json_ref(&value);
        let completed = Decision::StepCompleted(StepCompleted {
            input_id,
            ..StepCompleted::new(step.clone(), nth(self.attempt(step)), output)
        });
        self.append_of(step, completed);
        self.settled(step, &Ok(value));
    }

    /// The step's attempt failed. `is_in_doubt` is whether one that has an
    /// effect may have had it all the same.
    pub fn fail(&mut self, step: &Id, why: Failure, is_in_doubt: bool) {
        let attempt = self.attempt(step);
        let record = self.record(step);
        self.release(step, None);
        let has_effect = |record: &Arc<Record>| record.what.has_effect();
        let is_in_doubt = is_in_doubt && record.as_ref().is_some_and(has_effect);
        let again = record.as_ref();
        let again = again.and_then(|record| is_tried_again(record, &why, attempt, is_in_doubt));
        let is_last = again.is_none();
        let failed = StepFailed::new(step.clone(), nth(attempt), why.clone(), is_last);
        self.append_of(step, Decision::StepFailed(failed));
        if is_in_doubt {
            self.doubt(step);
        }
        match again {
            Some(retry) => self.schedule(step, attempt + 1, retry, &why),
            None => self.settled(step, &Err(why)),
        }
    }

    /// A step has settled for good: the function is handed it, and where it
    /// was an undo that steps await, so have they.
    fn settled(&mut self, step: &Id, gave: &Gave) {
        if self.known.is_own(step) {
            self.settled.push(step.clone());
            return;
        }
        let Some(undone) = undone_by(step) else {
            return;
        };
        let awaiting: Vec<Id> = self.known.awaiting(undone).cloned().collect();
        for waits in awaiting {
            self.settle(&waits, gave.clone(), None);
        }
    }

    fn schedule(&mut self, step: &Id, next: u64, retry: &Retry, why: &Failure) {
        let timer = format!("retry-{step}-{next}");
        let fire_at = self.after(wait_before(next, retry, why));
        self.set_timer(&timer, fire_at.clone());
        let scheduled = Decision::StepAttemptScheduled(StepAttemptScheduled {
            step_id: step.clone(),
            next_attempt: nth(next),
            timer_id: id(&timer),
            fire_at,
        });
        self.append_of(step, scheduled);
    }

    /// What a step is given that awaits an undo which need not be made any
    /// more. An empty text or null in the place of an output since erased
    /// would pass for it.
    fn undone_now(&self, undo: &Id) -> Gave {
        if self.step(undo).is_some_and(is_erased) {
            let why = format!(
                "{undo} was made, and what it gave was erased since: go on without that, for the \
                 undo is not made again"
            );
            return Err(Failure::new("unread", why));
        }
        self.answer(undo).unwrap_or(Ok(Value::Null))
    }

    /// Settles the next step whose answer was there when it began or, where
    /// a step before it took that, leaves it waiting. An early signal is
    /// taken here and not when its step begins: a step let go first leaves
    /// it. `false`: there is no such step.
    pub fn settle_ready(&mut self) -> bool {
        let Some(step) = self.ready.pop_front() else {
            return false;
        };
        let record = self.record(&step);
        let is_running = self.state.step_phase(&step) == Some(StepPhase::Running);
        let Some(record) = record.filter(|_| is_running) else {
            return true;
        };
        if matches!(record.what, What::Now {}) {
            self.settle(&step, Ok(json!(self.now())), None);
            return true;
        }
        if let Some(undone) = record.what.undoes() {
            let gave = self.undone_now(&undo_id(undone));
            self.settle(&step, gave, None);
            return true;
        }
        let early = self.early(&record.what);
        if early.is_none() || matches!(record.what, What::Signal(_)) {
            self.await_input(&step, &record.what);
        }
        if let Some(early) = early {
            self.settle(&step, Ok(early.said), early.input_id);
        }
        true
    }

    /// Gives up what a step still holds, as far as it can be. The order is
    /// the format's. `stopping` is why the function is over, where that is
    /// why: its children are then stopped, which undo what they did, and not
    /// cancelled.
    fn release(&mut self, step: &Id, stopping: Option<&str>) {
        let attempt = self.attempt(step);
        self.clear_timer(&format!("timeout-{step}-{attempt}"));
        self.clear_timer(&format!("retry-{step}-{attempt}"));
        self.clear_timer(&format!("sleep-{step}"));
        let record = self.record(step);
        let what = record.as_ref().map(|record| &record.what);
        // The undo it awaits, not begun, waits for its step on behalf of no
        // other.
        if let Some(undone) = what.and_then(What::undoes) {
            if self.known.is_alone_awaiting(step, undone) {
                self.clear_timer(&format!("quiet-{undone}"));
            }
        }
        if self.state.gate_is_open(step) {
            let gate_id = step.clone();
            self.append(Decision::GateCleared(GateRef { gate_id }));
        }
        if what.is_none_or(|what| what.awaits(step).is_some()) {
            self.await_no_more(step);
        }
        if what.is_none_or(|what| matches!(what, What::Child(_))) {
            let live = self.children(step);
            let live = live.filter(|child| child.status.is_none() && !child.cancel_requested);
            let live: Vec<Id> = live.map(|child| child.child_run_id.clone()).collect();
            for child in live {
                self.cancel_child(child, stopping);
            }
        }
    }

    pub fn cancel_child(&mut self, child: Id, stopping: Option<&str>) {
        let mut asked = ChildCancelRequested::new(child);
        asked.input = stopping.map(|reason| StopInput {
            kind: ModuleInputKind::new(STOP.kind()).expect("a module's input"),
            data: json!(Stop::because(reason)),
        });
        self.append(Decision::ChildCancelRequested(asked));
    }

    /// `by` is the step the function was last handed: what this one lost to.
    pub fn let_go(&mut self, step: &Id, by: Option<&Id>, stopping: Option<&str>) {
        self.release(step, stopping);
        self.stop(step, by);
    }

    /// Records that the step is over, and no more.
    pub fn stop(&mut self, step: &Id, by: Option<&Id>) {
        let stopped = Decision::CancelPropagated(StepBy {
            step_id: step.clone(),
            by: by.cloned(),
        });
        self.append_of(step, stopped);
    }
}
