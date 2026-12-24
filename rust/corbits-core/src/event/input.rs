//! The kernel's input kinds (§3.6).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::kind::kernel_kinds;
use super::shapes::{with_required, Failure, GateAnswer, InboundMessage, Ref, Sigs, SourceUsage};
use super::text::{Id, InputId, Principal};

kernel_kinds! {
    /// An input: what reached the run from outside it (§3.6).
    pub enum Input {
        "input.message" => Message(Box<MessageInput>),
        "input.signal" => Signal(SignalInput),
        "input.cancel" => Cancel(CancelInput),
        "input.timer" => Timer(TimerInput),
        "input.answer" => Answer(AnswerInput),
        "input.childEnded" => ChildEnded(ChildEndedInput),
        "input.refused" => Refused(RefusedInput),
    }
}

impl Input {
    /// The id the inbox knows it by, and takes it once under.
    pub fn input_id(&self) -> &InputId {
        match self {
            Input::Message(i) => &i.input_id,
            Input::Signal(i) => &i.input_id,
            Input::Cancel(i) => &i.input_id,
            Input::Timer(i) => &i.input_id,
            Input::Answer(i) => &i.input_id,
            Input::ChildEnded(i) => &i.input_id,
            Input::Refused(i) => &i.input_id,
        }
    }

    /// Takes the sender's `sigs` out, which a director is never handed.
    pub fn strip_sigs(&mut self) {
        match self {
            Input::Message(i) => i.sigs = None,
            Input::Signal(i) => i.sigs = None,
            Input::Cancel(i) => i.sigs = None,
            Input::Answer(i) => i.answer.sigs = None,
            Input::Timer(_) | Input::ChildEnded(_) | Input::Refused(_) => {}
        }
    }
}

with_required! {
    MessageInput(input_id: InputId, message: InboundMessage) { principal, sigs }
    SignalInput(input_id: InputId, signal_name: String, signal_id: Id, payload: Value) { correlation_id, principal, sigs }
    CancelInput(input_id: InputId, reason: String, origin: CancelOrigin) { principal, sigs }
    ChildEnd(status: ChildStatus) { output, error, usage }
    RefusedInput(input_id: InputId, kind: String, code: String, message: String) { rule }
}

/// `input.message`: a message to the run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct MessageInput {
    /// What the inbox takes the input once under.
    pub input_id: InputId,
    /// What was said.
    pub message: InboundMessage,
    /// Who sent it, as the node authenticated them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What that principal signed, a claim for a reader to check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

/// `input.signal`: a signal, which a `signal.awaited` of its name and
/// correlation id waits for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct SignalInput {
    /// What the inbox takes the input once under.
    pub input_id: InputId,
    /// The name an await must have to take it.
    pub signal_name: String,
    /// The sender's id for the signal itself.
    pub signal_id: Id,
    /// What the signal carries, which the protocol does not read.
    pub payload: Value,
    /// What the await's must equal. Absent, only an await that has none takes
    /// it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    /// Who sent it, as the node authenticated them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What that principal signed, a claim for a reader to check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

/// Who asked for the cancel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum CancelOrigin {
    /// The run itself, written `self`.
    #[serde(rename = "self")]
    Own,
    /// Someone who asked the node to cancel the run.
    Operator,
    /// The run that spawned it, by its node.
    Parent,
    /// An administrator. Nothing in this crate writes it.
    Admin,
}

/// `input.cancel`: someone asks the run to end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct CancelInput {
    /// What the inbox takes the input once under.
    pub input_id: InputId,
    /// Why, in the asker's words.
    pub reason: String,
    /// Who asked, by their part in the run.
    pub origin: CancelOrigin,
    /// Who asked, as the node authenticated them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What that principal signed, a claim for a reader to check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

/// `input.timer`: a timer the run set is due.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TimerInput {
    /// `_timer-` and the timer's id, so a timer fires once.
    pub input_id: InputId,
    /// The timer, as its `timer.set` named it.
    pub timer_id: Id,
}

/// `input.answer`: what a person answered a gate.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnswerInput {
    /// What the inbox takes the input once under.
    pub input_id: InputId,
    /// The gate answered, as its `gate.opened` named it.
    pub gate_id: Id,
    /// What was answered, and by whom.
    pub answer: GateAnswer,
}

/// A child's end, pushed by its node to its parent (§3.3).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ChildEndedInput {
    /// `_child-` and a hash of the child's id, so an end arrives once.
    pub input_id: InputId,
    /// The child, as its `child.spawned` named it.
    pub child_run_id: Id,
    /// How it ended.
    pub end: ChildEnd,
}

/// How a child ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChildStatus {
    /// It ended with `run.completed`.
    Completed,
    /// It ended with `run.failed`.
    Failed,
    /// It ended with `run.cancelled`.
    Cancelled,
}

/// How a child ended: its status, the output of a completed child, the
/// error of a failed one, and what its tree spent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct ChildEnd {
    /// Which of the three ends it was.
    pub status: ChildStatus,
    /// What a completed child gave, when it gave anything.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    /// Why a failed child failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// What it and its own ended children spent, a row for each source and
    /// model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Vec<SourceUsage>>,
}

/// `input.refused`: the executor's record of an input it could not take, in
/// the input's place.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct RefusedInput {
    /// The id of the input refused, which stays free for another input.
    pub input_id: InputId,
    /// The kind of the input refused.
    pub kind: String,
    /// Why it was refused, as a code to branch on.
    pub code: String,
    /// The transition rule the input broke (§6), by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Why it was refused, for a person.
    pub message: String,
}
