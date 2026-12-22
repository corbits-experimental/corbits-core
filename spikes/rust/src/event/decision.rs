//! The kernel's decision kinds (§3.1 to §3.4).

pub use std::num::NonZero;
use std::num::NonZeroU64;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::kind::kernel_kinds;
use super::shapes::{
    present, Failure, InboundMessage, InferenceSourceRef, ModuleRef, Ref, Sigs, TokenUsage,
    ToolCall, Trigger, Turn,
};
use super::text::{BlobName, Id, InputId, IsoTime, Labels, Name, NonEmpty, Principal};

kernel_kinds! {
    /// A decision: what the run decided (§3.1 to §3.4).
    pub enum Decision {
        "run.started" => RunStarted(RunStarted),
        "director.resolved" => DirectorResolved(DirectorResolved),
        "run.completed" => RunCompleted(RunCompleted),
        "run.failed" => RunFailed(RunFailed),
        "run.cancelled" => RunCancelled(RunCancelled),
        "cancel.propagated" => CancelPropagated(StepBy),
        "step.started" => StepStarted(StepStarted),
        "step.completed" => StepCompleted(StepCompleted),
        "step.failed" => StepFailed(StepFailed),
        "step.attemptScheduled" => StepAttemptScheduled(StepAttemptScheduled),
        "step.skipped" => StepSkipped(StepBy),
        "timer.set" => TimerSet(TimerSet),
        "timer.cleared" => TimerCleared(TimerRef),
        "signal.awaited" => SignalAwaited(SignalWait),
        "signal.abandoned" => SignalAbandoned(SignalWait),
        "gate.opened" => GateOpened(GateOpened),
        "gate.cleared" => GateCleared(GateRef),
        "child.spawned" => ChildSpawned(ChildSpawned),
        "child.cancelRequested" => ChildCancelRequested(ChildRef),
        "message.sent" => MessageSent(Box<MessageSent>),
        "turn.appended" => TurnAppended(TurnAppended),
        "turn.compacted" => TurnCompacted(TurnCompacted),
        "usage.recorded" => UsageRecorded(UsageRecorded),
        "checkpoint" => Checkpoint(Checkpoint),
        "values.erased" => ValuesErased(ValuesErased),
    }
}

impl Decision {
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Decision::RunCompleted(_) | Decision::RunFailed(_) | Decision::RunCancelled(_)
        )
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RunStarted {
    pub director_ref: Name,
    pub trigger: Trigger,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<NonEmpty>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<NonZeroU64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DirectorResolved {
    pub director_ref: Name,
    pub director_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modules: Option<Vec<ModuleRef>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunCompleted {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunFailed {
    pub error: Failure,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunCancelled {}

/// `cancel.propagated` and `step.skipped`: a step, and the step that
/// settled it, when one did.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StepBy {
    pub step_id: Id,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<Id>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StepStarted {
    pub step_id: Id,
    pub attempt: NonZeroU64,
    pub input: Ref,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StepCompleted {
    pub step_id: Id,
    pub attempt: NonZeroU64,
    pub output: Ref,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_id: Option<InputId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StepFailed {
    pub step_id: Id,
    pub attempt: NonZeroU64,
    pub error: Failure,
    pub retries_exhausted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routed_to: Option<Id>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StepAttemptScheduled {
    pub step_id: Id,
    pub next_attempt: NonZeroU64,
    pub timer_id: Id,
    pub fire_at: IsoTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TimerSet {
    pub timer_id: Id,
    pub at: IsoTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TimerRef {
    pub timer_id: Id,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SignalWait {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    pub signal_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GateType {
    Approval,
    Answer,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GateOpened {
    pub gate_id: Id,
    #[serde(rename = "type")]
    pub gate_type: GateType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<ToolCall>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub request: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<IsoTime>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GateRef {
    pub gate_id: Id,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ChildSpawned {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    pub child_run_id: Id,
    pub director_ref: Name,
    pub input: Ref,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<NonEmpty>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<NonZeroU64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ChildRef {
    pub child_run_id: Id,
}

/// A message to the run's parent (`to` is `parent`) or to a child, which
/// the node pushes to its inbox under `messageId`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MessageSent {
    pub message_id: InputId,
    pub to: Id,
    pub message: InboundMessage,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TurnAppended {
    pub turn: Turn,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TurnCompacted {
    pub from_seq: NonZeroU64,
    pub to_seq: NonZeroU64,
    pub summary: Vec<Turn>,
    pub compactor: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UsageRecorded {
    pub usage: TokenUsage,
    pub source: InferenceSourceRef,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Checkpoint {
    pub message: String,
}

/// The node's record of an erasure (§3.7): `values` names the values
/// erased, and without it every value at or before the event is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ValuesErased {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "some_values"
    )]
    pub values: Option<Vec<ValueRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
}

/// An erasure of some values names at least one; one of every value names
/// none.
fn some_values<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<ValueRef>>, D::Error> {
    let values = Vec::<ValueRef>::deserialize(deserializer)?;
    if values.is_empty() {
        return Err(serde::de::Error::custom("values names at least one value"));
    }
    Ok(Some(values))
}

/// One value of a log by the event's seq and its position in it, or bytes
/// by their blob, wherever the log lists them (§3.7).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ValueRef {
    Position(ValuePosition),
    Bytes(BytesRef),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ValuePosition {
    pub seq: NonZeroU64,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BytesRef {
    pub blob: BlobName,
}
