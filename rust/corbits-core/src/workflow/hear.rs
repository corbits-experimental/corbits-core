//! What the cause of a decision means for the steps, whatever the function
//! now is: a parked run and one being undone hear it alike.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::book::{Book, Gave};
use super::end::NOT_UNDONE;
use super::format::{attempt_of, child_id, is_doubtful, Kept};
use super::record::What;
use super::refused::nests_deeper;
use crate::event::classed::Received;
use crate::event::decision::UsageRecorded;
use crate::event::input::{ChildEndedInput, ChildStatus};
use crate::event::port::InferenceOutput;
use crate::event::shapes::{ContentBlock, ResultContent, ToolResult};
use crate::event::{
    Answer, Call, Decision, Failure, Id, Input, InputId, Intent, Issued, Outcome, PortResult,
    Recorded,
};
use crate::readers::{blocks_text, result_text};
use crate::refs::ref_value;
use crate::state::views::StepPhase;

/// How deep a value may nest that an event of the module holds: an event nests
/// at most 64 deep, and this stands in three objects.
const DEEPEST_NOTED: usize = 61;

/// The value, unless no event of the module could hold it.
fn noted(value: Value) -> Option<Value> {
    Some(value).filter(|value| !nests_deeper(value, DEEPEST_NOTED))
}

impl Book<'_> {
    pub fn hear(&mut self) {
        let cause = self.cause;
        // The step a call, a child or a wait of which this is about.
        let mut of: Option<String> = None;
        if let Some((intent, outcome)) = cause.outcome() {
            of = attempt_of(&intent.intent_id).map(|(step, _)| step.into());
            self.known.is_answered(&intent.intent_id);
            self.hear_outcome(intent, outcome);
        }
        match cause.input() {
            Some(Received::Kernel(input)) => {
                of = self.is_of(input).or(of);
                self.hear_input(input);
            }
            Some(Received::Module(input)) => {
                let kind = format!("input.{}:{}", input.module, input.name);
                if kind != super::STOP.kind() {
                    self.take(&input.input_id, &kind, input.data.clone());
                }
            }
            None => {}
        }
        self.begin_awaited(of.as_deref());
    }

    fn is_of(&self, input: &Input) -> Option<String> {
        match input {
            Input::ChildEnded(ended) => {
                let child = self.state.children.get(&ended.child_run_id)?;
                child.step_id.as_ref().map(Id::to_string)
            }
            Input::Timer(fired) => fired.timer_id.strip_prefix("quiet-").map(Into::into),
            _ => None,
        }
    }

    fn hear_input(&mut self, input: &Input) {
        match input {
            Input::Timer(fired) => self.hear_timer(&fired.timer_id),
            Input::Answer(answered) => {
                let step = answered.gate_id.clone();
                // The gate of a parked run is no step's.
                if self.is_open(&step) {
                    let answer = json!(answered.answer);
                    self.settle(&step, Ok(answer), Some(answered.input_id.clone()));
                }
            }
            Input::Signal(signal) => {
                // The kernel has paired it with a wait, which it no longer
                // lists.
                let awaited = self.state.signals.awaited.iter();
                let awaited: HashSet<&Id> =
                    awaited.filter_map(|wait| wait.step_id.as_ref()).collect();
                let step = self.running(|step, record| {
                    matches!(record.what, What::Signal(_)) && !awaited.contains(step)
                });
                if let Some(step) = step {
                    self.settle(&step, Ok(signal.payload.clone()), None);
                }
            }
            Input::ChildEnded(ended) => self.hear_child(ended),
            Input::Message(sent) => {
                let content = sent.message.content.clone().map(Value::String);
                let payload = || sent.message.payload.as_ref().map(|payload| json!(payload));
                let said = content.or_else(payload).unwrap_or_default();
                self.take(&sent.input_id, "input.message", said);
            }
            _ => {}
        }
    }

    /// A message or a module's input goes to the first step that waits for
    /// it, and is kept when none does. What is too deep to be kept is as
    /// nothing given: the input itself stands in the log.
    fn take(&mut self, input_id: &InputId, kind: &str, data: Value) {
        let step = self.running(|_, record| record.what.input_kind() == Some(kind));
        match step {
            Some(step) => self.settle(&step, Ok(data), Some(input_id.clone())),
            None => self.keep(Kept {
                input_id: input_id.to_string(),
                kind: kind.into(),
                data: noted(data),
            }),
        }
    }

    fn hear_timer(&mut self, timer: &str) {
        let attempt = |of: &str| timer.strip_prefix(of).and_then(attempt_of);
        if let Some((step, nth)) = attempt("retry-") {
            if let Some(step) = self.at_attempt(step, nth, StepPhase::Pending) {
                self.begin_again(&step);
                // What it waits for may have come since its last attempt, and
                // the function, which has been handed nothing, will not run
                // to take it.
                self.settle_ready();
            }
        } else if let Some((step, nth)) = attempt("timeout-") {
            if let Some(step) = self.at_attempt(step, nth, StepPhase::Running) {
                let why = Failure::new("timeout", format!("{step} took too long"));
                self.settle(&step, Err(why), None);
            }
        } else if let Some(step) = timer.strip_prefix("sleep-") {
            let nth = self.attempt(step);
            if let Some(step) = self.at_attempt(step, nth, StepPhase::Running) {
                self.settle(&step, Ok(Value::Null), None);
            }
        }
    }

    fn hear_outcome(&mut self, intent: &Intent, outcome: &Outcome) {
        if let Answer::Kernel(answer) = &outcome.answer {
            if let PortResult::Ok(Recorded::InferenceComplete(output)) = answer.result() {
                // Whether or not anyone still waits: it was spent.
                self.record_usage(intent, output);
            }
        }
        let Some(gave) = answer_gave(outcome) else {
            return;
        };
        let Some((step, nth)) = attempt_of(&intent.intent_id) else {
            return;
        };
        if let Some(step) = self.at_attempt(step, nth, StepPhase::Running) {
            self.settle(&step, gave, None);
        } else if nth <= self.attempt(step) {
            self.hear_late(step, gave);
        }
    }

    fn record_usage(&mut self, intent: &Intent, output: &InferenceOutput) {
        if let Call::Kernel(Issued::InferenceComplete(asked)) = &intent.call {
            let served = output.served.clone();
            self.append(Decision::UsageRecorded(UsageRecorded {
                usage: output.usage,
                source: served.unwrap_or_else(|| asked.source.clone()),
            }));
        }
    }

    fn hear_child(&mut self, ended: &ChildEndedInput) {
        let run = &ended.child_run_id;
        let child = self.state.children.get(run);
        let Some(step) = child.and_then(|child| child.step_id.clone()) else {
            return;
        };
        let nth = self.attempt(&step);
        let is_awaited = child_id(&self.state, &step, nth) == *run
            && self.at_attempt(&step, nth, StepPhase::Running).is_some();
        // One that was cut off undid nothing, and one that says so not all.
        let was_asked = child.is_some_and(|child| child.cancel_requested);
        let is_cut_off = ended.end.status == ChildStatus::Cancelled && !was_asked;
        match child_gave(ended) {
            Err(why) if is_awaited => {
                let is_left = why.code() == Some(NOT_UNDONE);
                let is_in_doubt = is_cut_off || is_left || is_doubtful(&why);
                self.fail(&step, why, is_in_doubt);
            }
            gave if is_awaited => self.settle(&step, gave, None),
            gave => self.hear_late(&step, gave),
        }
    }

    /// An output that comes when its step no longer waits for it is kept for
    /// the step's undo.
    fn hear_late(&mut self, step: &str, gave: Gave) {
        let record = self.record(step).filter(|record| record.n.is_some());
        let undo = record.as_ref().and_then(|record| record.undo.as_ref());
        let is_wanted = undo.is_some_and(|undo| undo.output_as.is_some());
        let step = self.step(step).map(|view| view.step_id.clone());
        if let (Some(step), Ok(output)) = (step.filter(|_| is_wanted), gave) {
            self.keep_late(&step, noted(output));
        }
    }
}

/// What a step is given of what a port or a module answered.
pub(super) fn answer_gave(outcome: &Outcome) -> Option<Gave> {
    Some(match &outcome.answer {
        Answer::Module { result, .. } => result.as_ref().map(Value::clone).map_err(Clone::clone),
        Answer::Kernel(answer) => match answer.result() {
            PortResult::Ok(Recorded::ToolsRun(output)) => tool_gave(&output.result),
            PortResult::Ok(Recorded::InferenceComplete(output)) => reply_of(output),
            PortResult::Ok(_) => return None,
            PortResult::Err(why) => Err(why.clone()),
        },
    })
}

/// What a model said, or its own refusal.
fn reply_of(output: &InferenceOutput) -> Gave {
    let blocks = &output.turn.content;
    let text = blocks_text(blocks);
    let is_declined = blocks.iter().any(|block| {
        matches!(
            block,
            ContentBlock::Refusal { .. } | ContentBlock::SafetyRating { .. }
        )
    });
    if is_declined {
        return Err(Failure::new("refused", text));
    }
    Ok(text.into())
}

fn tool_gave(result: &ToolResult) -> Gave {
    if let Some(error) = &result.error {
        return Err(error.into());
    }
    if result.is_error == Some(true) {
        return Err(Failure::new("tool-error", result_text(&result.content)));
    }
    if result.pending.is_some() {
        let why = "a workflow asks a person at a gate, not through a tool";
        return Err(Failure::new("pending", why));
    }
    Ok(match &result.content {
        ResultContent::Text(text) => Value::String(text.clone()),
        ResultContent::Structured(object) => Value::Object(object.clone()),
        blocks @ ResultContent::Blocks(_) => json!(blocks),
    })
}

pub(super) fn child_gave(ended: &ChildEndedInput) -> Gave {
    let end = &ended.end;
    if end.status == ChildStatus::Completed {
        return Ok(end.output.as_ref().map(ref_value).unwrap_or_default());
    }
    Err(end.error.clone().unwrap_or_else(|| {
        let how = match end.status {
            ChildStatus::Cancelled => "cancelled",
            _ => "failed",
        };
        Failure::new(&format!("child-{how}"), format!("the child {how}"))
    }))
}
