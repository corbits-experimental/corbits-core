//! The views of a run's state (§6), each as JSON names it.

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::id_set::IdSet;
use super::keyed::Keyed;
use super::shared::Shared;
use crate::event::classed::IntentEvent;
use crate::event::decision::{GateOpened, MessageSent, SignalWait, StopInput};
use crate::event::input::{CancelOrigin, ChildStatus};
use crate::event::shapes::{
    Failure, InferenceSourceRef, ModuleRef, Ref, SourceUsage, TokenUsage, ToolDefinition, Trigger,
    Turn,
};
use crate::event::text::{Id, InputId, IsoTime, Labels, Name, NonEmpty, Principal};
use crate::event::ModuleInput;
use crate::json::to_json;

/// Where a run stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum RunStatus {
    /// An empty log's: nothing started the run yet.
    #[default]
    Pending,
    /// Started, and not ended.
    Running,
    /// Ended with what it was for.
    Completed,
    /// Ended without, for the reason in [`StatusView::error`].
    Failed,
    /// Ended because someone asked it to.
    Cancelled,
}

impl RunStatus {
    /// The status as JSON spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            RunStatus::Pending => "pending",
            RunStatus::Running => "running",
            RunStatus::Completed => "completed",
            RunStatus::Failed => "failed",
            RunStatus::Cancelled => "cancelled",
        }
    }
}

impl fmt::Display for RunStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(self.as_str())
    }
}

/// The first `input.cancel` of a running run, without its `inputId` and
/// `sigs`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct CancelRequested {
    /// Why, in the words of whoever asked.
    pub reason: String,
    /// On whose side the cancel was asked for.
    pub origin: CancelOrigin,
    /// Who asked, when the node knew.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
}

/// What the run was started as and how it stands or ended.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct StatusView {
    /// Where it stands now.
    pub status: RunStatus,
    /// How many gates are open now.
    pub open_gates: usize,
    /// Absent until the run started, as is all that `run.started` says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<Id>,
    /// The id of the `run.started` event, the cause of what is decided on
    /// it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_id: Option<Id>,
    /// The director the run asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_ref: Option<Name>,
    /// The hash of the director now deciding, as the latest
    /// `director.resolved` records it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<String>,
    /// The hash the log recorded before `director_hash`, where that was
    /// another.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_hash: Option<String>,
    /// The seq of the latest `director.resolved`, where it put another hash
    /// in the place of the one before: a director that is asked at that very
    /// head has just taken the run over.
    #[serde(skip)]
    pub moved_at: Option<u64>,
    /// How many times a `director.resolved` put another hash in the place of
    /// the one before.
    #[serde(skip)]
    pub times_moved: u64,
    /// The hash `run.started` asked for, which the run is under until a
    /// director is resolved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_hash: Option<NonEmpty>,
    /// The modules the latest `director.resolved` declares, when it
    /// declares any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modules: Option<Vec<ModuleRef>>,
    /// What set the run off, as its starter gave it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<Trigger>,
    /// Who asked for the run, when the node knew.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What the run is for, as its starter says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
    /// Where the run runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    /// How long after `started_at` the node fails the run if no executor has
    /// appended to it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<u64>,
    /// The `at` of `run.started`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<IsoTime>,
    /// The `at` of the event that ended it, absent while it runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<IsoTime>,
    /// What it completed with, when it completed with anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    /// Why it failed, absent unless it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// Kept once asked for, since a cancel wins over any other end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancel_requested: Option<CancelRequested>,
    /// When every value of the run was erased (§3.7).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erased: Option<IsoTime>,
}

/// Where a step stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum StepPhase {
    /// Its retry timer fired: the next attempt may start.
    Pending,
    /// An attempt is under way.
    Running,
    /// An attempt gave the step its output.
    Completed,
    /// An attempt failed; it settles the step unless it is retried.
    Failed,
    /// It failed, and the run went on at the step it names.
    Routed,
    /// It waits on a retry timer.
    Scheduled,
    /// It was stopped before it settled.
    Cancelled,
    /// It never started and never will.
    Skipped,
}

impl StepPhase {
    /// The phase as JSON spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            StepPhase::Pending => "pending",
            StepPhase::Running => "running",
            StepPhase::Completed => "completed",
            StepPhase::Failed => "failed",
            StepPhase::Routed => "routed",
            StepPhase::Scheduled => "scheduled",
            StepPhase::Cancelled => "cancelled",
            StepPhase::Skipped => "skipped",
        }
    }

    /// Whether the step is done: it will not run again unless a failure is
    /// retried.
    pub fn is_settled(self) -> bool {
        !matches!(
            self,
            StepPhase::Pending | StepPhase::Running | StepPhase::Scheduled
        )
    }
}

/// A step as its latest event left it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct StepView {
    /// The key it is held under.
    pub step_id: Id,
    /// Where it stands now.
    pub phase: StepPhase,
    /// The attempt it is on or, scheduled, the next one; 0 when skipped.
    pub attempt: u64,
    /// The retry timer it waits on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timer_id: Option<Id>,
    /// What `step.started` gave it, kept through every later phase.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<Ref>,
    /// What it completed with, absent unless it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    /// The input it took, when it completed by taking one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_id: Option<InputId>,
    /// Why its latest attempt failed, kept while a retry is scheduled or may
    /// start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// The step the run went on at, when it is [`StepPhase::Routed`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routed_to: Option<Id>,
    /// The step that left a skipped one nothing to run on, or that won the
    /// race a cancelled one lost.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<Id>,
    /// The seq of the event that settled it, absent until it has. Steps
    /// settled in this order.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settled_seq: Option<u64>,
}

impl StepView {
    /// A step in `phase` at `attempt`, with nothing else recorded.
    pub fn new(step_id: Id, phase: StepPhase, attempt: u64) -> Self {
        Self {
            step_id,
            phase,
            attempt,
            timer_id: None,
            input: None,
            output: None,
            input_id: None,
            error: None,
            routed_to: None,
            by: None,
            settled_seq: None,
        }
    }
}

/// A turn of the conversation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct ConversationEntry {
    /// The seq that placed it. A summary takes the last seq of the range it
    /// stands for, so the conversation stays in seq order.
    pub seq: u64,
    /// The turn as it was appended, or one of a summary.
    pub turn: Turn,
}

/// An open gate: what a person was asked, and when.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct GateView {
    /// What `gate.opened` said.
    #[serde(flatten)]
    pub gate: GateOpened,
    /// The `at` of `gate.opened`.
    pub opened_at: IsoTime,
}

/// A signal received with no await to match it, without its `inputId`
/// and `sigs`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ReceivedSignal {
    /// What an await names to take it.
    pub signal_name: String,
    /// Its sender's id for it: the same one again is a redelivery.
    pub signal_id: Id,
    /// What its sender gave with it.
    pub payload: Value,
    /// Only an await with the same one takes the signal; with none, only an
    /// await with none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    /// Who sent it, when the node knew.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
}

/// The signals the run waits for and has received.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct SignalsView {
    /// The awaits no signal has taken yet, the earliest first.
    pub awaited: Vec<SignalWait>,
    /// Those no await has taken yet, the earliest first.
    pub unmatched: Vec<Shared<ReceivedSignal>>,
    /// The id of every signal received: one seen again is a redelivery.
    pub observed: IdSet,
}

/// A timer that was set and not cleared.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct TimerView {
    /// Fixed by the director, and spent once the timer fired.
    pub timer_id: Id,
    /// When it is due.
    pub at: IsoTime,
    /// One that fired stays listed, so it is told from one never set.
    pub fired: bool,
}

/// A run this one spawned.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ChildView {
    /// The key it is held under, and the run to look it up by.
    pub child_run_id: Id,
    /// The director the child runs.
    pub director_ref: Name,
    /// The version of the director the child is to run, when the parent's
    /// director carries it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<NonEmpty>,
    /// Where the child runs, when `child.spawned` named a pool.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    /// How many milliseconds the child may wait for its first executor before
    /// its node fails it; no bound when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<u64>,
    /// The step of this run it runs for, when it runs for one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    /// What it was handed.
    pub input: Ref,
    /// Whether this run asked for it to stop, which it may not have done yet.
    pub cancel_requested: bool,
    /// The module's input it was asked to stop by, until this run asks for a
    /// cancel itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancel_input: Option<StopInput>,
    /// How it ended, or `None` while it was not seen to end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<ChildStatus>,
    /// What it completed with, absent until it is seen to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    /// Why it failed, absent until it is seen to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// What it and its own children spent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Vec<SourceUsage>>,
    /// The seq of its `child.spawned`: the view is keyed, so a reader that
    /// wants the children in the order spawned sorts by it.
    pub spawned_seq: u64,
}

/// The latest `usage.recorded`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct LastUsage {
    /// What the one inference took, not a sum.
    pub usage: TokenUsage,
    /// The source it was spent at.
    pub source: InferenceSourceRef,
}

/// What the run itself spent, its children not included, and the counts a
/// director bounds its work by. Compaction lowers none of them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct UsageView {
    /// A row per source and model, in the order each was first recorded.
    pub by_source: Vec<SourceUsage>,
    /// Absent until any usage is recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<LastUsage>,
    /// The inference calls answered.
    pub inferences: u64,
    /// The inference calls that failed since the last one that answered.
    pub attempts: u64,
    /// The assistant turns appended, those carried in among them.
    pub assistant_turns: u64,
    /// The assistant turns since something from outside last reached the
    /// run at rest.
    pub cycle_turns: u64,
    /// Whether the last turn is an assistant's that calls no tool.
    pub resting: bool,
}

/// Where a sidecar stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum SidecarStatus {
    /// Started, and neither stopped nor found gone.
    Live,
    /// A stop was asked for, which is as good as done: recovery asks again.
    Stopped,
    /// A delivery or a call found it gone.
    Lost,
}

/// An isolated process the run started.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct SidecarView {
    /// The id its adapter minted.
    pub sidecar_id: Id,
    /// The key it was started with, which material for it is sealed to.
    pub public_key: String,
    /// The hash of the envelope delivered under each name, the latest one.
    pub delivered: BTreeMap<String, String>,
    /// Where it stands now.
    pub status: SidecarStatus,
}

/// Declares the views by the names readers ask for them by, in the order
/// they are listed: `Status = "status" => status,` is `ViewName::Status`,
/// spelled `status`, and `RunState::view` answers the field `status` for it.
macro_rules! views {
    ($($(#[$doc:meta])* $view:ident = $name:literal => $field:ident,)+) => {
        /// The name of a view of a run's state.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[non_exhaustive]
        pub enum ViewName {
            $($(#[$doc])* #[serde(rename = $name)] $view,)+
        }

        impl ViewName {
            /// Every view, in the order readers list them.
            pub const ALL: &'static [ViewName] = &[$(ViewName::$view),+];

            /// The view's name, as a node is asked for it.
            pub fn as_str(self) -> &'static str {
                match self {
                    $(ViewName::$view => $name,)+
                }
            }
        }

        impl FromStr for ViewName {
            type Err = UnknownView;

            fn from_str(name: &str) -> Result<Self, UnknownView> {
                match name {
                    $($name => Ok(ViewName::$view),)+
                    _ => Err(UnknownView(name.into())),
                }
            }
        }

        impl RunState {
            /// One view as JSON, as a node serves it by its name.
            pub fn view(&self, name: ViewName) -> Value {
                match name {
                    $(ViewName::$view => to_json(&self.$field),)+
                }
            }
        }
    };
}

views! {
    /// [`RunState::status`].
    Status = "status" => status,
    /// [`RunState::steps`].
    Steps = "steps" => steps,
    /// [`RunState::conversation`].
    Conversation = "conversation" => conversation,
    /// [`RunState::in_flight`].
    InFlight = "inFlight" => in_flight,
    /// [`RunState::gates`].
    Gates = "gates" => gates,
    /// [`RunState::signals`].
    Signals = "signals" => signals,
    /// [`RunState::timers`].
    Timers = "timers" => timers,
    /// [`RunState::children`].
    Children = "children" => children,
    /// [`RunState::messages`].
    Messages = "messages" => messages,
    /// [`RunState::usage`].
    Usage = "usage" => usage,
    /// [`RunState::isolation`].
    Isolation = "isolation" => isolation,
    /// [`RunState::tools`].
    Tools = "tools" => tools,
}

impl fmt::Display for ViewName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A name no view of a run's state has.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("a run's state has no view {0:?}")]
pub struct UnknownView(String);

/// A module's state in a run, and why it holds none of the run's events
/// when it does not.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct ModuleState {
    /// What its reducer made of the run, or its first state when `unread` or
    /// `absent` says why it holds none.
    pub state: Shared<Value>,
    /// The version the run declared that the module does not read.
    pub unread: Option<u64>,
    /// A value of one of its events is absent.
    pub absent: bool,
    /// The inputs of the module the run took, in log order: a step that
    /// waits for one finds it however early it came.
    pub received: Shared<Vec<Shared<ModuleInput>>>,
}

/// Each module's state, by the module's name.
pub type ModuleStates = BTreeMap<String, ModuleState>;

/// A run's state: one view per name, the head, and the ids it has used.
///
/// It is made by [`fold`](super::fold) and changed by
/// [`reduce`](super::reduce) alone, so a test builds the state it needs from
/// the events that lead to it. A clone is cheap however long the run is: the
/// two share every view until one of them changes it.
///
/// A state read back from its JSON holds no module's state. Continue one
/// only for a run whose director carries no modules, and fold any other from
/// its first event.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct RunState {
    /// The seq of the last event folded, 0 before any.
    pub head: u64,
    /// The id of every input the run took.
    pub input_ids: IdSet,
    /// The id of every intent it issued.
    pub intent_ids: IdSet,
    /// What the run is and how it stands.
    pub status: Shared<StatusView>,
    /// Every step the log names, by its id, which is no order of time.
    pub steps: Keyed<StepView>,
    /// The turns so far, a compacted range replaced by its summary.
    pub conversation: Shared<Vec<Shared<ConversationEntry>>>,
    /// The intents with no outcome yet, in log order.
    pub in_flight: Shared<Vec<Shared<IntentEvent>>>,
    /// The gates open now.
    pub gates: Shared<Vec<GateView>>,
    /// The signals waited for and received.
    pub signals: Shared<SignalsView>,
    /// The timers set and not cleared, in the order set.
    pub timers: Shared<Vec<Shared<TimerView>>>,
    /// Every run this one spawned, by its id. [`spawn_order`] lists them as
    /// they were spawned.
    ///
    /// [`spawn_order`]: crate::readers::spawn_order
    pub children: Keyed<ChildView>,
    /// Every message sent, in order: only its receiver's log says whether
    /// one arrived.
    pub messages: Shared<Vec<Shared<MessageSent>>>,
    /// What the run spent, and its counts of turns and inferences.
    pub usage: Shared<UsageView>,
    /// Every sidecar started, in order.
    pub isolation: Shared<Vec<SidecarView>>,
    /// What the latest `tools.list` that answered offers.
    pub tools: Option<Shared<Vec<ToolDefinition>>>,
    /// What a reader's modules hold of the run, beside the kernel's views
    /// and no part of them on the wire (§3.8).
    #[serde(skip)]
    pub modules: Shared<ModuleStates>,
}

impl RunState {
    /// Whether the run has ended.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self.status.status,
            RunStatus::Completed | RunStatus::Failed | RunStatus::Cancelled
        )
    }

    /// The run that spawned this one, as its trigger names it.
    pub fn parent_run_id(&self) -> Option<Id> {
        crate::child::parent_of(self).map(|link| link.parent_run_id)
    }

    /// The timer under `timer_id`, set and not cleared.
    pub fn timer(&self, timer_id: &str) -> Option<&TimerView> {
        let mut timers = self.timers.iter().map(|timer| &**timer);
        timers.find(|timer| *timer.timer_id == *timer_id)
    }

    /// Where the step stands, or `None` for one the log says nothing of.
    pub fn step_phase(&self, step_id: &str) -> Option<StepPhase> {
        self.steps.get(step_id).map(|step| step.phase)
    }

    /// Whether the gate still takes an answer.
    pub fn gate_is_open(&self, gate_id: &str) -> bool {
        self.gates.iter().any(|g| *g.gate.gate_id == *gate_id)
    }

    /// The intent in flight under `intent_id`.
    pub fn in_flight_intent(&self, intent_id: &str) -> Option<&IntentEvent> {
        let mut in_flight = self.in_flight.iter().map(|event| &**event);
        in_flight.find(|event| *event.intent().intent_id == *intent_id)
    }
}
