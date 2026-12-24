//! A run that code which does not fit it parked goes back to the version it
//! last went on under, as soon as a process holds that one.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::document::{LoadedDocument, Registry};
use corbits_core::local::LocalRuntimeBuilder;
use corbits_core::testing::tokio_clock;
use corbits_core::time::Clock;
use corbits_core::{
    json, Director, Failure, Flow, GateAnswer, LocalRuntime, Run, RunStatus, SignalName, Stores,
    Workflow, WorkflowDocument,
};
use serde_json::Value;

const MINUTE: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Waits a day and ends with `version`. It waits for a signal of its version
/// beside that, so no other version's code fits a run of it.
fn version(version: &'static str) -> Workflow {
    let waits = move |flow: Flow, (): ()| async move {
        let own = flow.signal(SignalName::<Value>::new(version));
        drop(flow.within(DAY, own).await);
        Ok::<_, Failure>(version)
    };
    Workflow::new("t", version, waits)
}

/// What outlives a process: the stores, and the time they go by.
struct Machine(Stores, Clock);

impl Machine {
    fn new() -> Self {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        Self(Stores::in_memory_at(&clock), clock)
    }

    fn process(&self) -> LocalRuntimeBuilder {
        let builder = LocalRuntime::builder().clock(self.1.clone());
        builder.stores(self.0.clone())
    }

    /// Starts run `r` in a process that then goes.
    async fn starts(&self, workflow: &Workflow) {
        let first = self.process().build().unwrap();
        let run = first.start(workflow, ()).run_id("r").await.unwrap();
        run.settled().await.unwrap();
        first.shutdown().await;
    }

    /// A process that holds `now` alone hears a message for the run, which
    /// it is then parked for, and goes.
    async fn is_parked_by(&self, now: Workflow) {
        let process = self.process().director(now).build().unwrap();
        let run = process.open("r").await.unwrap();
        run.send("hello?").await.unwrap();
        tokio::time::sleep(MINUTE).await;
        assert_eq!(run.report().await.unwrap().gates.len(), 1);
        process.shutdown().await;
    }
}

/// How often another version took the run.
async fn times_moved(run: &Run) -> u64 {
    run.state().await.unwrap().status.times_moved
}

#[tokio::test(start_paused = true)]
async fn a_bad_deploy_mended_by_holding_both_needs_nobody() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    machine.is_parked_by(version("2")).await;

    let both = machine.process().director(version("2"));
    let both = both.previous(version("1")).build().unwrap();
    // Its timer is the next cause.
    let run = both.open("r").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "1");
}

#[tokio::test(start_paused = true)]
async fn an_approval_has_it_go_back_at_once() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    machine.is_parked_by(version("2")).await;

    let both = machine.process().director(version("2"));
    let both = both.previous(version("1")).build().unwrap();
    let run = both.open("r").await.unwrap();
    let gate = run.report().await.unwrap().gates[0].clone();
    run.answer(&gate, GateAnswer::approved()).await.unwrap();
    tokio::time::sleep(MINUTE).await;
    let state = run.state().await.unwrap();
    assert!(state.gates.is_empty());
    let first = version("1");
    assert_eq!(state.status.director_hash.as_deref(), Some(first.hash()));
    assert_eq!(run.output::<String>().await.unwrap(), "1");
}

#[tokio::test(start_paused = true)]
async fn two_bad_deploys_do_not_hide_the_good_one() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    machine.is_parked_by(version("2")).await;
    machine.is_parked_by(version("3")).await;

    let all = machine.process().director(version("3"));
    let all = all.previous(version("2")).previous(version("1"));
    let run = all.build().unwrap().open("r").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "1");
}

#[tokio::test(start_paused = true)]
async fn a_rollback_takes_the_run_back() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    machine.is_parked_by(version("2")).await;

    let back = machine.process().director(version("1")).build().unwrap();
    let run = back.open("r").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "1");
}

#[tokio::test(start_paused = true)]
async fn a_run_whose_version_nobody_holds_stays_parked_and_is_told_of_once() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    let told: Arc<Mutex<Vec<String>>> = Arc::default();
    let telling = told.clone();
    let second = machine
        .process()
        .director(version("2"))
        .on_problem(move |_, why| telling.lock().unwrap().push(why.to_string()))
        .build()
        .unwrap();
    let run = second.open("r").await.unwrap();
    for _ in 0..3 {
        run.send("hello?").await.unwrap();
        tokio::time::sleep(MINUTE).await;
    }
    tokio::time::sleep(DAY).await;
    let report = run.report().await.unwrap();
    assert_eq!((report.status, report.gates.len()), (RunStatus::Running, 1));
    let told = told.lock().unwrap().clone();
    assert_eq!(told.len(), 1, "{told:?}");
    let says = "Hold the version it last went on under too, by `.previous(..)`, and it goes on";
    assert!(told[0].contains(says), "{told:?}");
}

/// Of two processes on the same stores one holds both versions, and the
/// other the one that does not fit alone. Whichever hears a cause decides it,
/// and neither writes a thing where none came.
#[tokio::test(start_paused = true)]
async fn two_processes_do_not_pass_a_run_to_and_fro() {
    let machine = Machine::new();
    machine.starts(&version("1")).await;
    let one = machine.process().director(version("2"));
    let one = one.previous(version("1")).build().unwrap();
    let other = machine.process().director(version("2")).build().unwrap();
    let run = one.open("r").await.unwrap();
    let same = other.open("r").await.unwrap();
    for _ in 0..5 {
        run.send("a").await.unwrap();
        same.send("b").await.unwrap();
        tokio::time::sleep(MINUTE).await;
    }
    let moved = times_moved(&run).await;
    assert!(moved <= 10, "moved {moved} times for 10 messages");
    let head = run.state().await.unwrap().head;
    tokio::time::sleep(60 * MINUTE).await;
    assert_eq!(run.state().await.unwrap().head, head);
    // Alone, the one that holds both ends it.
    other.shutdown().await;
    run.send("c").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "1");
}

/// A document that waits a minute in a step of this name, and beside that an
/// hour and a day.
fn waits(short: &str) -> LoadedDocument {
    let document = json!({
        "id": "t",
        "steps": {
            short: { "wait": { "forMs": 60_000 } },
            "hour": { "wait": { "forMs": 3_600_000 } },
            "day": { "wait": { "forMs": 86_400_000 } }
        }
    });
    let document = WorkflowDocument::from_json(document).unwrap();
    Registry::new().load(&document).unwrap()
}

#[tokio::test(start_paused = true)]
async fn a_documents_run_goes_back_too() {
    let machine = Machine::new();
    let first = machine.process().build().unwrap();
    let run = first.start(&waits("nap"), json!({})).run_id("r").await;
    let run = run.unwrap();
    tokio::time::sleep(2 * MINUTE).await;
    assert!(run.state().await.unwrap().steps["nap"].output.is_some());
    first.shutdown().await;

    let second = machine.process().director(waits("rest")).build();
    let second = second.unwrap();
    let run = second.open("r").await.unwrap();
    tokio::time::sleep(60 * MINUTE).await;
    assert_eq!(run.report().await.unwrap().gates.len(), 1);
    second.shutdown().await;

    let both = machine.process().director(waits("rest"));
    let both = both.previous(waits("nap")).build().unwrap();
    let run = both.open("r").await.unwrap();
    let ended = run.ended().await.unwrap();
    assert_eq!(ended.status, RunStatus::Completed);
    let state = run.state().await.unwrap();
    let nap = waits("nap");
    assert_eq!(state.status.director_hash.as_deref(), Some(nap.hash()));
    assert!(!state.steps.contains_key("rest"));
}
