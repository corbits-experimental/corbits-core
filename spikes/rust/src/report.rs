//! A run's report: how it stands, as every node says it.

use serde::Serialize;
use serde_json::Value;

use crate::event::kind::awaits_input;
use crate::event::Failure;
use crate::readers::{last_reply, open_gates, spawn_order, OpenGate};
use crate::refs::ref_value;
use crate::state::{RunState, RunStatus};

/// What a run that has not ended waits on. `Executor`, that no executor
/// serves a director of its tree, only a hub can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WaitingOn {
    Answer,
    Input,
    Signal,
    Child,
    Timer,
    Message,
    Executor,
}

impl WaitingOn {
    /// Whether only a caller can send it.
    fn is_callers(self) -> bool {
        matches!(
            self,
            WaitingOn::Answer | WaitingOn::Input | WaitingOn::Signal | WaitingOn::Message
        )
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunReport {
    pub run_id: String,
    pub status: RunStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    /// The gates open in the run's tree, its children's included.
    pub gates: Vec<OpenGate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<WaitingOn>,
}

/// Whether a node's `run` returns with a report: the run is not running, or
/// waits on what only a caller can send.
pub fn is_settled(status: RunStatus, waiting_on: Option<WaitingOn>) -> bool {
    status != RunStatus::Running || waiting_on.is_some_and(WaitingOn::is_callers)
}

/// The report of the run whose state is `tree`'s first, within that tree.
/// `queued`: an input waits in the inbox for a run of the tree, so the run
/// waits on nobody.
///
/// # Panics
///
/// When `tree` is empty: a run is always of its own tree.
pub fn run_report(tree: &[&RunState], queued: bool) -> RunReport {
    let state = tree[0];
    let gates = open_gates(tree.iter().copied());
    RunReport {
        run_id: (state.status.run_id.as_ref()).map_or_else(String::new, ToString::to_string),
        status: state.status.status,
        output: state.status.output.as_ref().map(ref_value),
        error: state.status.error.clone(),
        reply: last_reply(state),
        waiting_on: waiting_on(state, tree, !gates.is_empty(), queued),
        gates,
    }
}

/// A child that still works is waited on before the run's own awaits; one
/// that waits on a caller only after them.
fn waiting_on(
    state: &RunState,
    tree: &[&RunState],
    gated: bool,
    queued: bool,
) -> Option<WaitingOn> {
    if state.status.status != RunStatus::Running || queued {
        return None;
    }
    if gated {
        return Some(WaitingOn::Answer);
    }
    let children: Vec<Option<WaitingOn>> = (spawn_order(state).into_iter())
        .filter(|child| child.status.is_none())
        .map(|child| {
            let held = |run: &&&RunState| run.status.run_id.as_ref() == Some(&child.child_run_id);
            waiting_on(tree.iter().find(held)?, tree, false, false)
        })
        .collect();
    if children
        .iter()
        .any(|on| !on.is_some_and(WaitingOn::is_callers))
    {
        return Some(WaitingOn::Child);
    }
    let awaited = &state.signals.awaited;
    if awaited.iter().any(|wait| awaits_input(&wait.signal_name)) {
        return Some(WaitingOn::Input);
    }
    if !awaited.is_empty() {
        return Some(WaitingOn::Signal);
    }
    if let Some(Some(first)) = children.first() {
        return Some(*first);
    }
    if state.timers.iter().any(|timer| !timer.fired) {
        return Some(WaitingOn::Timer);
    }
    let working = !state.in_flight.is_empty() || state.status.director_hash.is_none();
    (!working).then_some(WaitingOn::Message)
}
