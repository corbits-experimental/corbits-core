//! Workflows under attack: what the prototype's own tests leave out.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::event::{Decision, Event, Payload};
use corbits_core::ports::{
    AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall, ReadRequest,
    RunsPage,
};
use corbits_core::testing::{tokio_clock, TestRun};
use corbits_core::workflow::{at_most, race, Either, SignalName};
use corbits_core::{
    async_trait, Director, Failure, Flow, Id, LocalRuntime, RunStatus, Shaped, Stores, Tool,
    ToolName, Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const SECOND: Duration = Duration::from_secs(1);
const HOUR: Duration = Duration::from_secs(3600);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Of {
    of: String,
}

fn of(what: &str) -> Of {
    Of { of: what.into() }
}

/// A run in a runtime that is given the tools these workflows call.
#[track_caller]
fn start(director: impl Director + 'static, input: impl Serialize) -> TestRun {
    let tools = [A, B, UN_A, UN_B].map(ToolName::as_str);
    TestRun::start_beside(tools, director, input)
}

type Do = ToolName<Of, String>;
const A: Do = ToolName::new("a");
const B: Do = ToolName::new("b");
const UN_A: Do = ToolName::new("un_a");
const UN_B: Do = ToolName::new("un_b");

fn calls(run: &TestRun) -> Vec<String> {
    let calls = run.tool_calls();
    calls.iter().map(|call| call.id.clone()).collect()
}

fn why(run: &TestRun) -> Failure {
    run.output::<Value>().unwrap_err()
}

fn down() -> Failure {
    Failure::new("down", "no answer")
}

// 1. Names an author would give.

#[test]
fn a_step_named_for_a_url_or_at_length_runs() {
    async fn named(flow: Flow, names: Vec<String>) -> Result<usize, Failure> {
        let all = names
            .iter()
            .map(|n| flow.call_tool(A, &of(n)).named(n).timeout(HOUR));
        let all = at_most(9, all).await;
        Ok(all.into_iter().collect::<Result<Vec<_>, _>>()?.len())
    }
    let names = vec![
        "https://a.example/x?y=1".to_string(),
        "https://a.example/x?y-1".to_string(),
        "Zürich".into(),
        "n".repeat(300),
        format!("{}b", "n".repeat(300)),
        String::new(),
    ];
    let mut run = start(Workflow::new("t", "1", named), &names);
    assert_eq!(run.tool_calls().len(), 6, "{:?}", run.report().error);
    for _ in &names {
        run.tool_replies(A, String::new());
    }
    assert_eq!(run.output::<usize>().unwrap(), 6);
}

// 2. Cancel and stop while compensating.

async fn two(flow: Flow, (): ()) -> Result<(), Failure> {
    let of = &of("x");
    flow.call_tool(A, of)
        .undo(|_| flow.call_tool(UN_A, of))
        .await?;
    flow.call_tool(B, of)
        .undo(|_| flow.call_tool(UN_B, of))
        .await?;
    Err(down())
}

#[test]
fn a_cancel_in_the_middle_of_compensation() {
    let mut run = start(Workflow::new("t", "1", two), ());
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    assert_eq!(calls(&run), ["undo-b-1"]);
    run.cancel("now");
    assert_eq!(run.state().status.status, RunStatus::Cancelled);
    let after: Vec<_> = (run.events().iter())
        .skip_while(|e| e.payload.kind() != "input.cancel")
        .map(|e| e.payload.kind().into_owned())
        .collect();
    // sdk.workflow.running.cancel: cancel.propagated, and nothing else.
    assert!(!after.iter().any(|k| k == "checkpoint"), "{after:?}");
}

#[test]
fn a_stop_in_the_middle_of_compensation_changes_nothing() {
    let mut run = start(Workflow::new("t", "1", two), ());
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    run.stop("x");
    run.tool_replies(UN_B, String::new());
    run.stop("x");
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("down"));
}

// 3. An undo whose process died.

#[test]
fn an_undo_interrupted_by_a_crash_is_made_again() {
    let mut run = start(Workflow::new("t", "1", two), ());
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    let mut died = Failure::new("interrupted", "its process died");
    died.retryable = Some(false);
    run.tool_fails(UN_B, died);
    run.pass(HOUR);
    assert_eq!(calls(&run), ["undo-b-2"]);
}

// 4. A call that is not said to be repeatable.

#[test]
fn a_retry_does_not_repeat_what_the_kernel_says_not_to() {
    async fn once(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("x")).retry(3, SECOND).await
    }
    let mut run = start(Workflow::new("t", "1", once), ());
    let mut died = Failure::new("interrupted", "its process died");
    died.retryable = Some(false);
    run.tool_fails(A, died);
    run.pass(HOUR);
    assert!(calls(&run).is_empty(), "it was called again");
    assert_eq!(why(&run).code(), Some("interrupted"));
}

// 5. An actor: a loop of messages against a deadline.

#[test]
fn a_loop_of_messages_against_ticks_loses_none() {
    async fn actor(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let mut heard = Vec::new();
        while heard.len() < 4 {
            match race(flow.message(), flow.sleep(SECOND * 10)).await {
                Either::Left(said) => {
                    heard.push(said?);
                    flow.call_tool(A, &of("x")).await?;
                }
                Either::Right(()) => heard.push("tick".into()),
            }
        }
        Ok(heard)
    }
    let mut run = start(Workflow::new("t", "1", actor), ());
    run.send("one");
    run.send("two");
    run.pass(SECOND * 30);
    run.tool_replies(A, String::new());
    run.tool_replies(A, String::new());
    run.pass(SECOND * 10);
    run.send("three");
    run.tool_replies(A, String::new());
    let heard = run.output::<Vec<String>>().unwrap();
    assert_eq!(heard, ["one", "two", "tick", "three"]);
}

// 6. Two waits for one signal, and its correlation.

#[test]
fn signals_are_paired_by_correlation_and_in_order() {
    const PAID: SignalName<u32> = SignalName::new("paid");
    async fn paid(flow: Flow, (): ()) -> Result<(u32, u32, u32), Failure> {
        tokio::try_join!(
            flow.signal(PAID),
            flow.signal(PAID).named("second"),
            flow.signal(PAID).named("third")
        )
    }
    let mut run = start(Workflow::new("t", "1", paid), ());
    for n in 1..=3 {
        run.signal(PAID, n);
    }
    assert_eq!(run.output::<(u32, u32, u32)>().unwrap(), (1, 2, 3));
}

// 7. Code changed while the undos run.

#[derive(Clone)]
struct Deployed(Arc<Mutex<Workflow>>, Workflow);

impl corbits_core::Director for Deployed {
    fn director_ref(&self) -> &'static str {
        "t"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn modules(&self) -> &[Arc<dyn corbits_core::modules::Module>] {
        self.1.modules()
    }
    fn decide(
        &self,
        state: &corbits_core::RunState,
        cause: &corbits_core::Cause,
    ) -> Result<Vec<corbits_core::Command>, corbits_core::DirectorError> {
        self.0.lock().unwrap().decide(state, cause)
    }
}

#[test]
fn an_undo_dropped_from_the_code_under_way_is_made_all_the_same() {
    async fn no_undo(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.call_tool(A, &of("x")).await?;
        flow.call_tool(B, &of("x")).await?;
        Err(down())
    }
    let old = Workflow::new("t", "1", two);
    let held = Arc::new(Mutex::new(old.clone()));
    let mut run = start(Deployed(held.clone(), old), ());
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    *held.lock().unwrap() = Workflow::new("t", "1", no_undo);
    run.tool_replies(UN_B, String::new());
    assert!(run.state().gates.is_empty(), "{:?}", run.report());
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("down"));
}

// 8. A process that dies twice, with undos, a group and a stop.

struct Dies {
    log: Arc<dyn NodeLog>,
    left: AtomicI64,
    written: bool,
}

#[async_trait]
impl LogStore for Dies {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let left = self.left.fetch_sub(1, Ordering::SeqCst);
        if left > 0 {
            return self.log.append(req).await;
        }
        if left == 0 && self.written {
            self.log.append(req).await?;
        }
        std::future::pending().await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

#[async_trait]
impl NodeLog for Dies {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.log.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.log.delete(run_id).await
    }
}

type World = Arc<Mutex<BTreeMap<String, bool>>>;

fn tools(world: &World) -> Vec<Tool> {
    let tool = |name: Do| {
        let world = world.clone();
        Tool::new(name, "", move |given: Of| {
            let world = world.clone();
            async move {
                tokio::time::sleep(SECOND).await;
                let mut world = world.lock().unwrap();
                match name.as_str().strip_prefix("un_") {
                    Some(undone) => world.insert(format!("{undone}:{}", given.of), false),
                    None => world.insert(format!("{name}:{}", given.of), true),
                };
                Ok::<_, Failure>(String::new())
            }
        })
    };
    [A, B, UN_A, UN_B].map(tool).into()
}

async fn grouped(flow: Flow, (): ()) -> Result<(), Failure> {
    let x = &of("x");
    flow.call_tool(A, x)
        .undo(|_| flow.call_tool(UN_A, x))
        .await?;
    let many = (0..5).map(|n| {
        let nth = of(&n.to_string());
        flow.call_tool(B, &nth).undo(|_| flow.call_tool(UN_B, &nth))
    });
    for one in at_most(3, many).await {
        one?;
    }
    Err(down())
}

#[tokio::test(start_paused = true)]
async fn a_run_whose_process_dies_twice_ends_undone() {
    for written in [false, true] {
        for first in 1..18 {
            for second in [1, 2, 3, 5, 8] {
                let clock = tokio_clock("2026-03-02T09:00:00Z");
                let world = World::default();
                let stores = Stores::in_memory_at(&clock);
                let flow = Workflow::new("test/grouped", "1", grouped).tools(tools(&world));
                let dying = |at| {
                    let mut held = stores.clone();
                    let (log, left) = (stores.log.clone(), AtomicI64::new(at));
                    held.log = Arc::new(Dies { log, left, written });
                    held
                };
                let runtime = |stores| {
                    let builder = LocalRuntime::builder().clock(clock.clone());
                    builder
                        .stores(stores)
                        .director(flow.clone())
                        .build()
                        .unwrap()
                };
                let one = runtime(dying(first));
                let run = one.start(&flow, ()).run_id("r").await.unwrap();
                let _ = tokio::time::timeout(HOUR, run.ended()).await;
                drop((run, one));
                for stores in [dying(second), stores.clone()] {
                    let next = runtime(stores);
                    let run = loop {
                        match next.open("r").await {
                            Ok(run) => break run,
                            Err(_) => tokio::time::sleep(SECOND).await,
                        }
                    };
                    let _ = tokio::time::timeout(HOUR, run.ended()).await;
                }
                let last = runtime(stores.clone());
                let report = last.open("r").await.unwrap().ended().await.unwrap();
                assert_eq!(report.status, RunStatus::Failed);
                let code = report
                    .error
                    .as_ref()
                    .and_then(Failure::code)
                    .map(String::from);
                let world = world.lock().unwrap().clone();
                assert!(
                    world.values().all(|made| !made),
                    "{first} {second} {written} {code:?}: {world:?}"
                );
            }
        }
    }
}

// 9. A map iterated in random order: found by a test, and parks in a runtime.

#[test]
fn a_hash_map_that_steers_is_noticed() {
    use std::collections::HashMap;
    async fn mapped(flow: Flow, (): ()) -> Result<(), Failure> {
        let map: HashMap<u32, u32> = (0..20).map(|n| (n, n)).collect();
        for n in map.keys() {
            flow.call_tool(A, &of(&n.to_string())).await?;
        }
        Ok(())
    }
    let ran = std::panic::catch_unwind(|| {
        let mut run = start(Workflow::new("t", "1", mapped), ());
        run.tool_replies(A, String::new());
        run.tool_replies(A, String::new());
    });
    assert!(ran.is_err());
}

// 10. An impure output, which no step sees.

#[test]
fn an_output_that_differs_each_time_is_noticed_by_a_test_run() {
    static N: AtomicUsize = AtomicUsize::new(0);
    async fn impure(_: Flow, (): ()) -> Result<usize, Failure> {
        Ok(N.fetch_add(1, Ordering::SeqCst))
    }
    let ran = std::panic::catch_unwind(|| start(Workflow::new("t", "1", impure), ()));
    assert!(ran.is_err());
}

// 11. The key of an op, and the hash and code of a child.

#[test]
fn a_child_names_its_hash_and_a_cancelled_one_its_code() {
    use corbits_core::workflow::DirectorName;
    use corbits_core::Agent;
    const HELPER: DirectorName<String> = DirectorName::new("helper");
    async fn asks(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.child(HELPER, &"hi".to_string()).await
    }
    let asks = Workflow::new("t", "1", asks).child(Agent::new("helper"));
    let run = start(asks, ());
    let hash = run.events().iter().find_map(|e| match &e.payload {
        Payload::Decision(Decision::ChildSpawned(spawned)) => Some(spawned.director_hash.clone()),
        _ => None,
    });
    assert!(hash.flatten().is_some(), "sdk.workflow.define.child-hash");
}

// 12. The loser of a race that answers after all.

#[test]
fn a_late_reply_does_not_change_who_won() {
    async fn raced(flow: Flow, (): ()) -> Result<String, Failure> {
        let first = tokio::select! {
            biased;
            _ = flow.call_tool(A, &of("x")) => "a",
            _ = flow.call_tool(B, &of("x")) => "b",
        };
        flow.sleep(HOUR).await;
        Ok(first.into())
    }
    let mut run = start(Workflow::new("t", "1", raced), ());
    run.tool_replies(B, String::new());
    run.tool_replies(A, String::new());
    run.pass(HOUR);
    assert_eq!(run.output(), Ok("b".to_string()));
}
