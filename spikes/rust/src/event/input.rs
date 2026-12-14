//! The kernel's input kinds (§3.6).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::kind::kernel_kinds;
use super::shapes::{Failure, GateAnswer, InboundMessage, Ref, Sigs, SourceUsage};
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

    /// The input as a director is handed it: without the sender's `sigs`.
    pub fn without_sigs(&self) -> Input {
        let mut input = self.clone();
        match &mut input {
            Input::Message(i) => i.sigs = None,
            Input::Signal(i) => i.sigs = None,
            Input::Cancel(i) => i.sigs = None,
            Input::Answer(i) => i.answer.sigs = None,
            Input::Timer(_) | Input::ChildEnded(_) | Input::Refused(_) => {}
        }
        input
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MessageInput {
    pub input_id: InputId,
    pub message: InboundMessage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SignalInput {
    pub input_id: InputId,
    pub signal_name: String,
    pub signal_id: Id,
    pub payload: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CancelOrigin {
    #[serde(rename = "self")]
    Own,
    Operator,
    Parent,
    Admin,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CancelInput {
    pub input_id: InputId,
    pub reason: String,
    pub origin: CancelOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TimerInput {
    pub input_id: InputId,
    pub timer_id: Id,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnswerInput {
    pub input_id: InputId,
    pub gate_id: Id,
    pub answer: GateAnswer,
}

/// A child's end, pushed by its node to its parent (§3.3).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ChildEndedInput {
    pub input_id: InputId,
    pub child_run_id: Id,
    pub end: ChildEnd,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChildStatus {
    Completed,
    Failed,
    Cancelled,
}

/// How a child ended: its status, the output of a completed child, the
/// error of a failed one, and what its tree spent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChildEnd {
    pub status: ChildStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Vec<SourceUsage>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RefusedInput {
    pub input_id: InputId,
    pub kind: String,
    pub code: String,
    /// The transition rule the input broke (§6), by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    pub message: String,
}
