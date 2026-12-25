//! A run's report: how it stands, as every node says it.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::event::kind::{awaits_input, MESSAGE_AWAITED};
use crate::event::shapes::present;
use crate::event::{Failure, Id, Name};
use crate::parked_words;
use crate::readers::{children_to_look_up, last_reply, open_gates, OpenGate};
use crate::refs::ref_value;
use crate::standing::say_why_not_undone;
use crate::state::{RunState, RunStatus};

/// What a run that has not ended waits on. `Executor`, that no executor
/// serves a director of its tree, only a hub can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum WaitingOn {
    /// A gate open in its tree.
    Answer,
    /// An input of a module.
    Input,
    /// A signal it awaits by name.
    Signal,
    /// A child still at work.
    Child,
    /// A timer it set, and nothing else.
    Timer,
    /// Whatever its caller sends next.
    Message,
    /// An executor that serves the director of some run of its tree.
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

/// Where a run goes: the director it runs, and the pool it runs in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct DirectorAddress {
    /// The director's name, its `ref` as JSON.
    #[serde(rename = "ref")]
    pub reference: Name,
    /// The pool its start named, or `None` for a run placed in none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool: Option<Name>,
}

/// A run as its caller reads it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct RunReport {
    /// Empty for a run with no log, as every node writes it.
    pub run_id: String,
    /// How far it has come: `Pending` for a run with no log.
    pub status: RunStatus,
    /// The value its output names, once it completed with one. A null it
    /// completed with is `Some`.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub output: Option<Value>,
    /// Why it failed, once it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// The text of its latest assistant turn, absent before the first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    /// The gates open in the run's tree, its children's included.
    pub gates: Vec<OpenGate>,
    /// What it waits on, absent when it is not running, has work under way
    /// or has an input queued.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<WaitingOn>,
    /// With [`WaitingOn::Executor`], the address of each run of the tree no
    /// executor serves, once per ref and pool: a hub's to fill in, which
    /// hears from its executors.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unserved: Vec<DirectorAddress>,
}

impl DirectorAddress {
    /// The address of a run of director `reference`, in `pool` when it names
    /// one.
    pub fn new(reference: Name, pool: Option<Name>) -> Self {
        Self { reference, pool }
    }
}

/// Whether a node's `run` returns with a report: the run is not running, or
/// waits on what only a caller can send.
pub fn is_settled(status: RunStatus, waiting_on: Option<WaitingOn>) -> bool {
    status != RunStatus::Running || waiting_on.is_some_and(WaitingOn::is_callers)
}

/// The report of the run whose state is `state`, within its `tree`: itself
/// and the runs below it, as far as they are known. `queued` says that an
/// input waits in the inbox for a run of the tree, so the run waits on
/// nobody.
///
/// It is what any reader of the log makes of it, whatever decides the run.
pub fn run_report(state: &RunState, tree: &[&RunState], queued: bool) -> RunReport {
    let gates = open_gates(tree.iter().copied());
    let waiting_on = if state.status.status != RunStatus::Running || queued {
        None
    } else if gates.is_empty() {
        waiting_on(state, tree)
    } else {
        Some(WaitingOn::Answer)
    };
    RunReport {
        run_id: (state.status.run_id.as_ref()).map_or_else(String::new, ToString::to_string),
        status: state.status.status,
        output: state.status.output.as_ref().map(ref_value),
        error: state.status.error.clone(),
        reply: last_reply(state),
        gates,
        waiting_on,
        unserved: Vec::new(),
    }
}

/// The same for a person: the gate a run is parked at says how to free it,
/// which the log has no words for, and a run that left something not undone
/// why that was.
pub(crate) fn run_report_in_words(state: &RunState, tree: &[&RunState], queued: bool) -> RunReport {
    let mut report = run_report(state, tree, queued);
    for open in &mut report.gates {
        let gate = &mut open.gate.gate;
        if gate.reason.is_none() {
            gate.reason = parked_words::why(gate).map(|why| why.message);
        }
    }
    if let Some(error) = &mut report.error {
        say_why_not_undone(state, error);
    }
    report
}

/// A run being asked what it waits on: its open children still to ask, and
/// what those asked wait on, in the order spawned.
struct Asked<'a> {
    run: &'a RunState,
    open: std::vec::IntoIter<&'a Id>,
    children: Vec<Option<WaitingOn>>,
}

impl<'a> Asked<'a> {
    fn of(run: &'a RunState) -> Self {
        Self {
            run,
            open: children_to_look_up(run).into_iter(),
            children: Vec::new(),
        }
    }
}

/// What a running run waits on. A log may name a run as its own child, or a
/// tree nest without end, so the runs are walked with a stack kept here and
/// each is asked once: one met again before it answered is still at work,
/// as one the tree does not hold is.
fn waiting_on(state: &RunState, tree: &[&RunState]) -> Option<WaitingOn> {
    let mut held: HashMap<&Id, &RunState> = HashMap::new();
    for run in tree {
        if let Some(run_id) = &run.status.run_id {
            held.entry(run_id).or_insert(run);
        }
    }
    let mut answers: HashMap<&Id, Option<WaitingOn>> = HashMap::new();
    if let Some(run_id) = &state.status.run_id {
        answers.insert(run_id, None);
    }
    let mut stack = vec![Asked::of(state)];
    loop {
        let asked = stack.last_mut()?;
        if let Some(child) = asked.open.next() {
            let known = answers.get(child).copied();
            let running = held.get(child).copied();
            let running = running.filter(|run| run.status.status == RunStatus::Running);
            match (known, running) {
                (None, Some(run)) => {
                    answers.insert(child, None);
                    stack.push(Asked::of(run));
                }
                (known, _) => asked.children.push(known.flatten()),
            }
            continue;
        }
        let answer = awaited(asked.run, &asked.children);
        let run_id = asked.run.status.run_id.as_ref();
        stack.pop();
        let Some(parent) = stack.last_mut() else {
            return answer;
        };
        parent.children.push(answer);
        if let Some(run_id) = run_id {
            answers.insert(run_id, answer);
        }
    }
}

/// What a running run waits on, given what its open children do. A child
/// that still works is waited on before the run's own awaits; one that
/// waits on a caller only after them.
fn awaited(state: &RunState, children: &[Option<WaitingOn>]) -> Option<WaitingOn> {
    let works = |on: &Option<WaitingOn>| !on.is_some_and(WaitingOn::is_callers);
    if children.iter().any(works) {
        return Some(WaitingOn::Child);
    }
    let awaited = &state.signals.awaited;
    if awaited.iter().any(|wait| awaits_input(&wait.signal_name)) {
        return Some(WaitingOn::Input);
    }
    if awaited
        .iter()
        .any(|wait| wait.signal_name == MESSAGE_AWAITED)
    {
        return Some(WaitingOn::Message);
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::event::Event;
    use crate::state::{fold, tests::event_of};

    /// A running run that spawned `children`.
    fn run(run_id: &str, children: &[&str]) -> RunState {
        let started = json!({ "directorRef": "a", "trigger": { "type": "manual", "payload": {} } });
        let resolved = json!({ "directorRef": "a", "directorHash": "1" });
        let spawned = |child: &&str| {
            let data =
                json!({ "childRunId": child, "directorRef": "a", "input": { "ref": "text:" } });
            ("child.spawned", data)
        };
        let events = [("run.started", started), ("director.resolved", resolved)];
        let events = events.into_iter().chain(children.iter().map(spawned));
        let numbered = events.zip(1..);
        let events: Vec<Event> = numbered
            .map(|((kind, data), seq)| event_of(run_id, seq, kind, &data))
            .collect();
        fold(&events, None)
    }

    fn waits(runs: &[RunState]) -> Option<WaitingOn> {
        let tree: Vec<&RunState> = runs.iter().collect();
        run_report(&runs[0], &tree, false).waiting_on
    }

    #[test]
    fn a_run_below_itself_waits_on_a_child() {
        assert_eq!(waits(&[run("a", &["a"])]), Some(WaitingOn::Child));
        let circle = [run("a", &["b"]), run("b", &["a"])];
        assert_eq!(waits(&circle), Some(WaitingOn::Child));
    }

    #[test]
    fn a_run_two_others_spawned_answers_both() {
        let shared = [
            run("a", &["b", "c"]),
            run("b", &["d"]),
            run("c", &["d"]),
            run("d", &[]),
        ];
        assert_eq!(waits(&shared), Some(WaitingOn::Message));
        assert_eq!(waits(&shared[..3]), Some(WaitingOn::Child));
    }

    #[test]
    fn a_tree_however_deep_is_reported() {
        let ids: Vec<String> = (0..20_000).map(|i| format!("r{i}")).collect();
        let deep = ids.windows(2).map(|pair| run(&pair[0], &[&pair[1]]));
        let mut runs: Vec<RunState> = deep.collect();
        runs.push(run(&ids[ids.len() - 1], &[]));
        assert_eq!(waits(&runs), Some(WaitingOn::Message));
    }

    #[test]
    fn a_report_reads_back() {
        let state = run("a", &[]);
        let mut report = run_report(&state, &[&state], false);
        let reference = Name::new("a").unwrap();
        report.unserved.push(DirectorAddress::new(reference, None));
        // An output of null, which is not a run without one.
        report.output = Some(Value::Null);
        let written = serde_json::to_value(&report).unwrap();
        assert_eq!(written["unserved"], json!([{ "ref": "a" }]));
        assert_eq!(
            serde_json::from_value::<RunReport>(written).unwrap(),
            report
        );
    }
}
