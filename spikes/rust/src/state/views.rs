//! The views of a run's state (§6), each as JSON names it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::event::decision::{GateOpened, MessageSent, SignalWait};
use crate::event::input::{CancelOrigin, ChildStatus};
use crate::event::shapes::{
    Failure, InferenceSourceRef, ModuleRef, Ref, SourceUsage, TokenUsage, ToolDefinition, Trigger,
    Turn,
};
use crate::event::text::{Id, InputId, IsoTime, Labels, Name, Principal};
use crate::event::{Event, Intent, Payload};

/// The ids a run has used, served as a record of `true`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct IdSet(BTreeSet<String>);

impl IdSet {
    pub fn has(&self, id: &str) -> bool {
        self.0.contains(id)
    }

    pub(super) fn add(&mut self, id: &str) {
        self.0.insert(id.to_string());
    }
}

impl Serialize for IdSet {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.0.iter().map(|id| (id, true)))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    #[default]
    Pending,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl RunStatus {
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

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CancelRequested {
    pub reason: String,
    pub origin: CancelOrigin,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusView {
    pub status: RunStatus,
    pub open_gates: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<Id>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_id: Option<Id>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modules: Option<Vec<ModuleRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<Trigger>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<IsoTime>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<IsoTime>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancel_requested: Option<CancelRequested>,
    /// When every value of the run was erased (§3.7).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erased: Option<IsoTime>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StepPhase {
    Pending,
    Running,
    Completed,
    Failed,
    Routed,
    Scheduled,
    Cancelled,
    Skipped,
}

impl StepPhase {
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

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepView {
    pub step_id: Id,
    pub phase: StepPhase,
    pub attempt: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timer_id: Option<Id>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<Ref>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_id: Option<InputId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routed_to: Option<Id>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<Id>,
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
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ConversationEntry {
    pub seq: u64,
    pub turn: Turn,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateView {
    #[serde(flatten)]
    pub gate: GateOpened,
    pub opened_at: IsoTime,
}

/// A signal received with no await to match it, without its `inputId`
/// and `sigs`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceivedSignal {
    pub signal_name: String,
    pub signal_id: Id,
    pub payload: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct SignalsView {
    pub awaited: Vec<SignalWait>,
    pub unmatched: Vec<ReceivedSignal>,
    pub observed: IdSet,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerView {
    pub timer_id: Id,
    pub at: IsoTime,
    pub fired: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildView {
    pub child_run_id: Id,
    pub director_ref: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub director_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_to_start_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_id: Option<Id>,
    pub input: Ref,
    pub cancel_requested: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<ChildStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Ref>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Vec<SourceUsage>>,
    /// The seq of its `child.spawned`: the view is keyed, so a reader that
    /// wants the children in the order spawned sorts by it.
    pub spawned_seq: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LastUsage {
    pub usage: TokenUsage,
    pub source: InferenceSourceRef,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageView {
    pub by_source: Vec<SourceUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<LastUsage>,
    pub inferences: u64,
    pub attempts: u64,
    pub assistant_turns: u64,
    /// The assistant turns since something from outside last reached the
    /// run at rest.
    pub cycle_turns: u64,
    /// Whether the last turn is an assistant's that calls no tool.
    pub resting: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SidecarStatus {
    Live,
    Stopped,
    Lost,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarView {
    pub sidecar_id: Id,
    pub public_key: String,
    pub delivered: BTreeMap<String, String>,
    pub status: SidecarStatus,
}

/// The views of a run's state, in the order readers list them.
pub const VIEW_NAMES: [&str; 12] = [
    "status",
    "steps",
    "conversation",
    "inFlight",
    "gates",
    "signals",
    "timers",
    "children",
    "messages",
    "usage",
    "isolation",
    "tools",
];

/// A module's state in a run, and why it holds none of the run's events
/// when it does not.
#[derive(Clone, Debug, PartialEq)]
pub struct ModuleState {
    pub state: Value,
    /// The version the run declared that the module does not read.
    pub unread: Option<u64>,
    /// A value of one of its events is absent.
    pub absent: bool,
}

/// Each module's state, by the module's name.
pub type ModuleStates = BTreeMap<String, ModuleState>;

/// A run's state: one view per name, the head, and the ids it has used.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunState {
    pub head: u64,
    pub input_ids: IdSet,
    pub intent_ids: IdSet,
    pub status: StatusView,
    pub steps: BTreeMap<Id, StepView>,
    pub conversation: Vec<ConversationEntry>,
    pub in_flight: Vec<Event>,
    pub gates: Vec<GateView>,
    pub signals: SignalsView,
    pub timers: Vec<TimerView>,
    pub children: BTreeMap<Id, ChildView>,
    pub messages: Vec<MessageSent>,
    pub usage: UsageView,
    pub isolation: Vec<SidecarView>,
    pub tools: Option<Vec<ToolDefinition>>,
    /// What a reader's modules hold of the run, beside the kernel's views
    /// and no part of them on the wire (§3.8).
    #[serde(skip)]
    pub modules: ModuleStates,
}

impl RunState {
    pub fn is_terminal(&self) -> bool {
        matches!(
            self.status.status,
            RunStatus::Completed | RunStatus::Failed | RunStatus::Cancelled
        )
    }

    /// The run that spawned this one, as its trigger names it.
    pub fn parent_run_id(&self) -> Option<&str> {
        crate::child::parent_of(self).map(|link| link.parent_run_id)
    }

    pub fn timer(&self, timer_id: &str) -> Option<&TimerView> {
        self.timers.iter().find(|t| *t.timer_id == *timer_id)
    }

    pub fn step_phase(&self, step_id: &str) -> Option<StepPhase> {
        self.steps.get(step_id).map(|step| step.phase)
    }

    pub fn gate_is_open(&self, gate_id: &str) -> bool {
        self.gates.iter().any(|g| *g.gate.gate_id == *gate_id)
    }

    /// The intent in flight under `intent_id`: its event, and the intent.
    pub fn in_flight_intent(&self, intent_id: &str) -> Option<(&Event, &Intent)> {
        self.in_flight
            .iter()
            .find_map(|event| match &event.payload {
                Payload::Intent(intent) if *intent.intent_id == *intent_id => Some((event, intent)),
                _ => None,
            })
    }
}
