//! The kernel's decision kinds (§3.1 to §3.4).

use std::num::NonZeroU64;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::kind::kernel_kinds;
use super::shapes::{
    present, shapes, Failure, InboundMessage, InferenceSourceRef, ModuleRef, Ref, Sigs, TokenUsage,
    ToolCall, Trigger, Turn,
};
use super::text::{
    BlobName, Id, InputId, IsoTime, Labels, ModuleInputKind, Name, NonEmpty, Principal,
};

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
        "child.cancelRequested" => ChildCancelRequested(ChildCancelRequested),
        "message.sent" => MessageSent(Box<MessageSent>),
        "turn.appended" => TurnAppended(TurnAppended),
        "turn.compacted" => TurnCompacted(TurnCompacted),
        "usage.recorded" => UsageRecorded(UsageRecorded),
        "checkpoint" => Checkpoint(Checkpoint),
        "values.erased" => ValuesErased(ValuesErased),
    }
}

impl Decision {
    /// Whether it ends the run.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Decision::RunCompleted(_) | Decision::RunFailed(_) | Decision::RunCancelled(_)
        )
    }
}

shapes! {
    /// `run.started`: the first event of every log, appended by the node.
    #[non_exhaustive]
    pub struct RunStarted => new {
        /// The director the run asks for, by name.
        pub director_ref: Name,
        /// What started the run.
        pub trigger: Trigger,
        /// The build of the director the run asks for.
        opt director_hash: NonEmpty,
        /// Who asked for the run, as the node authenticated them; a child's is
        /// its parent's.
        opt principal: Principal,
        /// What the principal signed, a claim for a reader to check.
        opt sigs: Sigs,
        /// What the run is for, in its starter's words; a child's are its
        /// parent's.
        opt labels: Labels,
        /// The executors that may lead the run; any when absent.
        opt pool: Name,
        /// How long the run may wait for an executor before the node ends it.
        opt schedule_to_start_ms: NonZeroU64,
    }

    /// `director.resolved`: which build of the director leads the run from here,
    /// and the modules it declares.
    #[non_exhaustive]
    pub struct DirectorResolved => new {
        /// The director that leads, by name.
        pub director_ref: Name,
        /// The version of the director the run is decided under from here.
        pub director_hash: String,
        /// Absent for a director that carries none. A module's kind is legal only
        /// while the latest `director.resolved` declares the module.
        opt modules: Vec<ModuleRef>,
    }

    /// `run.completed`: the run ended with what it was for.
    #[derive(Default)]
    #[non_exhaustive]
    pub struct RunCompleted {
        /// What the run gave, when it gave anything.
        opt output: Ref,
    }

    /// `run.failed`: the run ended without.
    pub struct RunFailed {
        /// Why the run failed.
        pub error: Failure,
    }

    /// `run.cancelled`: the run ended because someone asked it to.
    pub struct RunCancelled {}

    /// `cancel.propagated` and `step.skipped`: a step, and the step that
    /// settled it, when one did.
    #[non_exhaustive]
    pub struct StepBy => new {
        /// The step stopped or skipped.
        pub step_id: Id,
        /// The step that settled first. Without it, a cancel stopped the step, or
        /// the director decided not to run it.
        opt by: Id,
    }

    /// `step.started`: an attempt at a step begins.
    pub struct StepStarted {
        /// The step begun.
        pub step_id: Id,
        /// Which attempt this is, counted from 1.
        pub attempt: NonZeroU64,
        /// What the attempt is given.
        pub input: Ref,
    }

    /// `step.completed`: the attempt gave the step its output.
    #[non_exhaustive]
    pub struct StepCompleted => new {
        /// The step settled.
        pub step_id: Id,
        /// The attempt that succeeded, counted from 1.
        pub attempt: NonZeroU64,
        /// What the step gave.
        pub output: Ref,
        /// The input whose payload is the output, for a step that waited for one.
        opt input_id: InputId,
    }

    /// `step.failed`: the attempt failed, and whether another follows.
    #[non_exhaustive]
    pub struct StepFailed => new {
        /// The step whose attempt failed.
        pub step_id: Id,
        /// The attempt that failed, counted from 1.
        pub attempt: NonZeroU64,
        /// Why the attempt failed.
        pub error: Failure,
        /// Whether no further attempt follows.
        pub retries_exhausted: bool,
        /// The step that takes over from the failed one.
        opt routed_to: Id,
    }

    /// `step.attemptScheduled`: the step is tried again once a timer fires.
    pub struct StepAttemptScheduled {
        /// The step to try again.
        pub step_id: Id,
        /// The attempt the timer starts, greater than the step's last.
        pub next_attempt: NonZeroU64,
        /// The timer waited for, set by a `timer.set` before this event.
        pub timer_id: Id,
        /// When that timer is due.
        pub fire_at: IsoTime,
    }

    /// `timer.set`: `input.timer` is due at `at`. Set again, a timer moves.
    pub struct TimerSet {
        /// The timer, which the `input.timer` names when it fires.
        pub timer_id: Id,
        /// When the timer is due.
        pub at: IsoTime,
    }

    /// `timer.cleared`: the timer no longer fires.
    pub struct TimerRef {
        /// The timer cleared.
        pub timer_id: Id,
    }

    /// `signal.awaited` and `signal.abandoned`: the run waits for a signal of
    /// this name, or no longer does.
    #[non_exhaustive]
    pub struct SignalWait => new {
        /// The step that waits; absent when the run itself does.
        opt step_id: Id,
        /// The name an `input.signal` must have, or the kind of a module's input
        /// to wait for.
        pub signal_name: String,
        /// What the signal's must equal. Absent, it pairs only with a signal that
        /// has none.
        opt correlation_id: String,
    }
}

/// What a gate waits for: someone to allow or deny a call, or someone to
/// supply the result of a call or a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum GateType {
    /// Asks whether a call may run; answered by a `decision`.
    Approval,
    /// Asks for the result of a call or a step; answered by `content`.
    Answer,
}

shapes! {
    /// `gate.opened`: the run waits for a person.
    #[non_exhaustive]
    pub struct GateOpened => new {
        /// What the `input.answer` names the gate by.
        pub gate_id: Id,
        /// What kind of answer the gate takes, written `type`.
        #[serde(rename = "type")]
        pub gate_type: GateType,
        /// The step the gate holds, when it holds one.
        opt step_id: Id,
        /// The call the gate holds back.
        opt call: ToolCall,
        /// What the person answering is shown.
        #[serde(deserialize_with = "present")]
        opt request: Value,
        /// Why it asks, for the person answering.
        opt reason: String,
        /// The deadline, as a description: the director's own `timer.set` is what
        /// acts on it.
        opt expires_at: IsoTime,
        /// Set where a run is parked at the gate, and all that a node goes by to
        /// know that it is.
        opt parked: Parked,
    }

    /// What marks the gate of a parked run, whose log its code does not fit: the
    /// hashes of two versions of its director. Neither is a value, so no erasure
    /// takes them.
    #[derive(Eq)]
    pub struct Parked {
        /// The version that parked the run, and that it is under while it is
        /// parked.
        pub director_hash: NonEmpty,
        /// The version it last went on under, to which it goes back once that is
        /// held. The same as `director_hash` for code changed under a version
        /// nobody raised.
        pub went_on_hash: NonEmpty,
    }
}

impl Parked {
    /// `None` where either is no hash.
    pub(crate) fn new(director_hash: &str, went_on_hash: &str) -> Option<Self> {
        Some(Self {
            director_hash: NonEmpty::new(director_hash).ok()?,
            went_on_hash: NonEmpty::new(went_on_hash).ok()?,
        })
    }
}

impl GateOpened {
    /// What a caller finds the gate by, with [`Run::gate`](crate::Run::gate):
    /// the tool whose call it holds back, or else the step that asks, or, of a
    /// gate of neither, its id.
    ///
    /// ```
    /// # async fn list(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// for gate in run.settled().await?.gates {
    ///     println!("{} is asked for since {}", gate.name(), gate.gate.opened_at.as_str());
    /// }
    /// # Ok(()) }
    /// ```
    pub fn name(&self) -> &str {
        match (&self.call, &self.step_id) {
            (Some(call), _) => &call.name,
            (None, Some(step)) => step,
            (None, None) => &self.gate_id,
        }
    }
}

shapes! {
    /// `gate.cleared`: the gate is closed.
    pub struct GateRef {
        /// The gate cleared.
        pub gate_id: Id,
    }

    /// `child.spawned`: the node starts another run whose parent is this one.
    #[non_exhaustive]
    pub struct ChildSpawned => new {
        /// The step the child runs for, when it runs for one.
        opt step_id: Id,
        /// The id the parent chose for the child's run.
        pub child_run_id: Id,
        /// The director the child runs, by name.
        pub director_ref: Name,
        /// What the child is given, in its trigger's payload.
        pub input: Ref,
        /// The version of the child's director to start it under.
        opt director_hash: NonEmpty,
        /// The executors that may lead the child; any when absent, and never the
        /// parent's pool by default.
        opt pool: Name,
        /// How long the child may wait for an executor, in milliseconds, before
        /// the node ends it. It waits however long when absent.
        opt schedule_to_start_ms: NonZeroU64,
    }

    /// `child.cancelRequested`: the node cancels the child, or pushes it the
    /// input it is to stop by.
    #[non_exhaustive]
    pub struct ChildCancelRequested => new {
        /// The run to cancel, one this run spawned.
        pub child_run_id: Id,
        /// What the child is pushed in place of a cancel, while its director
        /// declares the module the kind names.
        opt input: StopInput,
    }

    /// The input of a module that asks a child to stop in its own time.
    pub struct StopInput {
        /// `input.<module>:<name>`: no kind of the kernel's own.
        pub kind: ModuleInputKind,
        /// What the module's input says.
        pub data: Value,
    }

    /// A message to the run's parent (`to` is `parent`) or to a child, which
    /// the node pushes to its inbox under `messageId`.
    pub struct MessageSent {
        /// The `inputId` the receiver's `input.message` has.
        pub message_id: InputId,
        /// `parent`, or the run id of a live child.
        pub to: Id,
        /// What is sent.
        pub message: InboundMessage,
    }

    /// `turn.appended`: a turn joins the conversation the model is sent.
    pub struct TurnAppended {
        /// The turn, added after those already there.
        pub turn: Turn,
    }

    /// `turn.compacted`: `summary` stands in for the turns of the events from
    /// `from_seq` to `to_seq`, both among them.
    pub struct TurnCompacted {
        /// The first seq of the range.
        pub from_seq: NonZeroU64,
        /// The last seq of the range.
        pub to_seq: NonZeroU64,
        /// What stands in for the range's turns; empty, they are dropped.
        pub summary: Vec<Turn>,
        /// The name of what wrote the summary.
        pub compactor: String,
        /// Why the conversation was compacted.
        pub reason: String,
    }

    /// `usage.recorded`: tokens spent on one source.
    pub struct UsageRecorded {
        /// The tokens spent, added to what the run has spent.
        pub usage: TokenUsage,
        /// The source and model they were spent on.
        pub source: InferenceSourceRef,
    }

    /// `checkpoint`: a note in the log, which changes no view.
    pub struct Checkpoint {
        /// The note, for whoever reads the log.
        pub message: String,
    }

    /// The node's record of an erasure (§3.7): `values` names the values
    /// erased, and without it every value at or before the event is.
    #[derive(Default)]
    #[non_exhaustive]
    pub struct ValuesErased {
        /// The values erased; every value at or before the event when absent.
        #[serde(deserialize_with = "some_values")]
        opt values: Vec<ValueRef>,
        /// Who ordered it, as the node authenticated them.
        opt principal: Principal,
    }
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
    /// One value, by where it is in the log.
    Position(ValuePosition),
    /// Bytes, by their blob, wherever the log lists it.
    Bytes(BytesRef),
}

shapes! {
    /// A value by the event it is in and its JSON Pointer within `data`.
    pub struct ValuePosition {
        /// The seq of the event the value is in.
        pub seq: NonZeroU64,
        /// The value's JSON Pointer within the event's `data`.
        pub path: String,
    }

    /// Bytes by the blob that holds them.
    pub struct BytesRef {
        /// The blob erased.
        pub blob: BlobName,
    }
}
