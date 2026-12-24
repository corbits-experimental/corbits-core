//! Workflows where they could go wrong: between any two events, in the
//! middle of a group, at awkward messages, and under code that changed.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::event::Event;
use corbits_core::modules::{Module, ModuleOf, StateName};
use corbits_core::ports::{
    AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall, ReadRequest,
    RunsPage,
};
use corbits_core::testing::{say, tokio_clock, TestRun};
use corbits_core::workflow::{
    at_most, is_parked_at, race, DirectorName, Either, Phase, Problem, Reading, SignalName, CHANGED,
};
use corbits_core::{
    async_trait, json, Agent, Cause, Command, Director, DirectorError, Draft, Failure, Flow, Gate,
    GateAnswer, Id, LocalRuntime, On, RunState, RunStatus, Shaped, StepName, Stores, Tool,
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
    let tools = [A, B, C, UN_A, UN_B, UN_C].map(ToolName::as_str);
    TestRun::start_beside(tools, director, input)
}

type Do = ToolName<Of, String>;
const A: Do = ToolName::new("a");
const B: Do = ToolName::new("b");
const C: Do = ToolName::new("c");
const UN_A: Do = ToolName::new("un_a");
const UN_B: Do = ToolName::new("un_b");
const UN_C: Do = ToolName::new("un_c");

fn calls(run: &TestRun) -> Vec<String> {
    run.tool_calls()
        .iter()
        .map(|call| call.id.clone())
        .collect()
}

fn why(run: &TestRun) -> Failure {
    run.output::<Value>().unwrap_err()
}

fn down() -> Failure {
    Failure::new("down", "no answer")
}

fn kinds(run: &TestRun) -> Vec<String> {
    let kinds = run.events().iter().map(|e| e.payload.kind().into_owned());
    kinds.collect()
}

// --- A crash between any two events ---

/// A log that stops answering at one append, as a process killed there: the
/// batch is lost, or is written and nobody hears of it.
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

/// What the tools did, by the name of what they did it to: an effect of a
/// name is made once however often it is asked for.
type World = Arc<Mutex<BTreeMap<String, bool>>>;

fn tools(world: &World, lost: &'static str) -> Vec<Tool> {
    let tool = |name: Do| {
        let world = world.clone();
        Tool::new(name, "", move |given: Of| {
            let world = world.clone();
            async move {
                tokio::time::sleep(SECOND).await;
                if name.as_str() == lost {
                    return Err(Failure::new("lost", "for good"));
                }
                let mut world = world.lock().unwrap();
                match name.as_str().strip_prefix("un_") {
                    Some(undone) => world.insert(format!("{undone}:{}", given.of), false),
                    None => world.insert(format!("{name}:{}", given.of), true),
                };
                Ok(format!("{name} {}", given.of))
            }
        })
    };
    [A, B, C, UN_A, UN_B, UN_C].map(tool).into()
}

async fn trip(flow: Flow, to: String) -> Result<String, Failure> {
    let to = &of(&to);
    let undo = |tool| flow.call_tool(tool, to).retry(9, SECOND);
    let a = flow
        .call_tool(A, to)
        .retry(9, SECOND)
        .idempotent()
        .undo(|_| undo(UN_A))
        .await?;
    flow.sleep(HOUR).await;
    let many = (0..4).map(|n| {
        let nth = of(&format!("{}-{n}", to.of));
        flow.call_tool(B, &nth)
            .retry(9, SECOND)
            .idempotent()
            .undo(|_| flow.call_tool(UN_B, &nth).retry(9, SECOND))
    });
    let b = at_most(2, many).await;
    let b = b.into_iter().collect::<Result<Vec<_>, _>>()?;
    let c = flow.call_tool(C, to).retry(9, SECOND).unless(["lost"]);
    let c = c.idempotent().undo(|_| undo(UN_C)).await?;
    Ok(format!("{a}, {}, {c}", b.join(", ")))
}

/// Runs a trip whose process dies at the append `at`, and has another
/// process take it over. Whether it died.
async fn dying(at: i64, written: bool, lost: &'static str) -> bool {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let world = World::default();
    let stores = Stores::in_memory_at(&clock);
    let dies = Arc::new(Dies {
        log: stores.log.clone(),
        left: AtomicI64::new(at),
        written,
    });
    let mut first = stores.clone();
    first.log = dies.clone();
    let trips = Workflow::new("test/trip", "1", trip).tools(tools(&world, lost));
    let runtime = |stores| {
        let builder = LocalRuntime::builder().clock(clock.clone());
        let builder = builder.stores(stores).director(trips.clone());
        builder.build().unwrap()
    };
    let killed = runtime(first);
    let begun = killed.start(&trips, "x").run_id("trip").await.unwrap();
    let ended = tokio::time::timeout(3 * HOUR, begun.ended()).await;
    let killed_it = dies.left.load(Ordering::SeqCst) < 0;
    assert_eq!(killed_it, ended.is_err(), "append {at}");
    drop((begun, killed));

    let next = runtime(stores);
    let run = loop {
        // Killed at its first append, the run is an input that waits.
        match next.open("trip").await {
            Ok(run) => break run,
            Err(_) => tokio::time::sleep(SECOND).await,
        }
    };
    let report = tokio::time::timeout(24 * HOUR, run.ended()).await;
    let report = report.expect("it ends").unwrap();
    let world = world.lock().unwrap().clone();
    if lost.is_empty() {
        assert_eq!(report.status, RunStatus::Completed, "{at}: {report:?}");
        let said = "a x, b x-0, b x-1, b x-2, b x-3, c x";
        assert_eq!(report.output, Some(json!(said)));
        assert!(world.values().all(|made| *made) && world.len() == 6);
    } else {
        let code = report.error.as_ref().and_then(Failure::code);
        assert_eq!(code, Some("lost"), "{at}: {report:?}");
        assert!(world.values().all(|made| !made), "{at}: {world:?}");
    }
    killed_it
}

#[tokio::test(start_paused = true)]
async fn a_run_killed_at_any_append_is_finished_by_another_process() {
    let mut most = 0;
    for lost in ["", "c"] {
        for written in [false, true] {
            // At 0 the start itself is lost, which its caller sees.
            let mut at = 1;
            while dying(at, written, lost).await {
                at += 1;
            }
            most = most.max(at);
        }
    }
    println!("killed at each of {most} appends, before and after it");
    assert!(most > 15);
}

// --- Groups ---

async fn pair(flow: Flow, (): ()) -> Result<(String, String), Failure> {
    let of = &of("x");
    tokio::try_join!(
        flow.call_tool(A, of).undo(|_| flow.call_tool(UN_A, of)),
        flow.call_tool(B, of).undo(|_| flow.call_tool(UN_B, of)),
    )
}

#[test]
fn a_failure_in_a_group_lets_the_rest_go_and_undoes_it_once_it_is_out_of_the_way() {
    let mut run = start(Workflow::new("t", "1", pair), ());
    assert_eq!(calls(&run), ["a-1", "b-1"]);
    run.tool_fails(A, down());
    // `b` is let go, but may still do what it was asked.
    assert_eq!(calls(&run), ["b-1"]);
    run.tool_replies(B, "too late".to_string());
    assert_eq!(calls(&run), ["undo-b-1"]);
    run.tool_replies(UN_B, String::new());
    assert_eq!(why(&run).code(), Some("down"));
}

#[test]
fn an_answer_given_up_on_is_not_waited_for_longer_than_it_had() {
    async fn pair(flow: Flow, (): ()) -> Result<(), Failure> {
        let of = &of("x");
        let b = flow
            .call_tool(B, of)
            .timeout(HOUR)
            .undo(|_| flow.call_tool(UN_B, of));
        tokio::try_join!(flow.call_tool(A, of), b).map(drop)
    }
    let mut run = start(Workflow::new("t", "1", pair), ());
    run.tool_fails(A, down());
    run.pass(HOUR);
    assert_eq!(calls(&run), ["b-1", "undo-b-1"]);
}

#[test]
fn a_join_waits_for_all_and_futures_of_other_crates_work() {
    use futures_util::stream::{FuturesUnordered, StreamExt};

    async fn unordered(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let mut all: FuturesUnordered<_> = (0..5)
            .map(|n| {
                flow.call_tool(A, &of(&n.to_string()))
                    .named(format!("n{n}"))
            })
            .collect();
        let mut said = Vec::new();
        while let Some(one) = all.next().await {
            said.push(one?);
        }
        let more = futures_util::stream::iter(5..9)
            .map(|n| flow.call_tool(B, &of(&n.to_string())))
            .buffered(2);
        said.extend(more.map(Result::unwrap).collect::<Vec<_>>().await);
        said.push(format!(
            "{:?}",
            tokio::join!(flow.now(), flow.sleep(SECOND)).1
        ));
        Ok(said)
    }
    let mut run = start(Workflow::new("t", "1", unordered), ());
    for n in [3, 0, 4, 1, 2] {
        run.tool_replies(A.at(format!("n{n}")), format!("{n}"));
    }
    for said in ["b1", "b2", "b3", "b4"] {
        assert!(run.tool_calls().len() <= 2);
        run.tool_replies(B, said.to_string());
    }
    run.pass(SECOND);
    let said = ["3", "0", "4", "1", "2", "b1", "b2", "b3", "b4", "()"];
    assert_eq!(run.output::<Vec<String>>().unwrap(), said);
}

#[test]
fn who_won_a_race_wins_it_in_every_replay() {
    async fn racing(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        let mut won = String::new();
        for _ in 0..3 {
            let who = race(flow.call_tool(A, of), flow.call_tool(B, of)).await;
            won += match who {
                Either::Left(_) => "a",
                Either::Right(_) => "b",
            };
        }
        flow.call_tool(C, of).await?;
        Ok(won)
    }
    let mut run = start(Workflow::new("t", "1", racing), ());
    run.tool_replies(B.at("b"), String::new());
    // The loser's answer comes late, twice.
    run.tool_replies(A.at("a-2"), String::new());
    run.tool_replies(A.at("a"), String::new());
    run.tool_replies(B.at("b-2"), String::new());
    run.tool_replies(B.at("b-3"), String::new());
    run.tool_replies(C, String::new());
    assert_eq!(run.output::<String>().unwrap(), "bab");
}

// --- Cancel and stop ---

async fn stoppable(flow: Flow, (): ()) -> Result<String, Failure> {
    let of = &of("x");
    flow.call_tool(A, of)
        .undo(|_| flow.call_tool(UN_A, of))
        .await?;
    flow.call_tool(B, of)
        .undo(|_| flow.call_tool(UN_B, of))
        .await
}

fn stops() -> Workflow {
    Workflow::new("t", "1", stoppable)
}

fn stopping() -> TestRun {
    let mut run = start(stops(), ());
    run.tool_replies(A, String::new());
    run
}

#[test]
fn a_stop_undoes_what_was_done() {
    let mut run = stopping();
    run.stop("changed my mind");
    run.tool_replies(B, String::new());
    run.tool_replies(UN_B, String::new());
    run.stop("and again");
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("stopped"));
    assert_eq!(why(&run).message, "changed my mind");
}

#[test]
fn a_cancel_undoes_nothing_and_the_log_says_what_is_left() {
    let mut run = stopping();
    run.cancel("now");
    assert_eq!(run.state().status.status, RunStatus::Cancelled);
    let left = Reading::of(run.events()).unwrap();
    assert_eq!(left.owed, ["b", "a"]);
    // `b` was under way, and may land yet.
    assert_eq!(left.unanswered, ["b"]);
    assert_eq!((left.phase, left.waiting), (Phase::Ended, vec![]));
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_hangs_holds_up_no_cancel_no_stop_and_no_timeout() {
    async fn hung(flow: Flow, wait: u64) -> Result<String, Failure> {
        let hung = flow.call_tool(A, &of("x"));
        flow.within(Duration::from_secs(wait), hung).await?
    }
    let hangs = Tool::new(A, "", |_: Of| {
        std::future::pending::<Result<String, Failure>>()
    });
    let hung = Workflow::new("t", "1", hung).tool(hangs);
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let runtime = LocalRuntime::builder().clock(clock).build().unwrap();
    for (n, code) in [None, Some("stopped"), Some("timeout")]
        .into_iter()
        .enumerate()
    {
        let wait = if n == 2 { 60 } else { 1_000_000 };
        let begun = tokio::time::Instant::now();
        let run = runtime.start(&hung, wait).await.unwrap();
        tokio::time::sleep(SECOND).await;
        match n {
            0 => run.cancel("enough").await.unwrap(),
            1 => run.stop("enough").await.unwrap(),
            _ => {}
        }
        let report = run.ended().await.unwrap();
        assert_eq!(report.error.as_ref().and_then(Failure::code), code);
        assert!(begun.elapsed() < 2 * Duration::from_secs(60), "{n}");
    }
}

#[test]
fn a_call_nobody_knows_the_end_of_is_not_made_again_unasked_and_is_undone() {
    let mut run = start(Workflow::new("t", "1", stoppable), ());
    run.tool_fails(A, Failure::new("interrupted", "its process died"));
    assert_eq!(calls(&run), ["undo-a-1"]);
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("interrupted"));
}

#[test]
fn a_child_that_is_let_go_is_cancelled() {
    const CHILD: DirectorName<String> = DirectorName::new("helper");
    async fn asking(flow: Flow, (): ()) -> Result<String, Failure> {
        let child = flow.child(CHILD, &"hi".to_string());
        flow.within(HOUR, child).await?
    }
    let asking = Workflow::new("t", "1", asking).child(Agent::new("helper"));
    let mut run = start(asking.clone(), ());
    run.child_replies("helper", "hello");
    assert_eq!(run.output::<String>().unwrap(), "hello");
    let mut run = start(asking, ());
    run.pass(HOUR);
    // It is asked to stop, and waited for: it may have more to undo.
    assert_eq!(run.report().status, RunStatus::Running);
    run.child_cancelled("helper");
    assert_eq!(why(&run).code(), Some("timeout"));
    assert!(run.state().children.values().all(|c| c.cancel_requested));
}

// --- Messages and signals at awkward times ---

#[test]
fn messages_that_come_early_or_during_a_step_are_kept_in_order() {
    async fn chat(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let mut heard = vec![flow.message().await?];
        flow.call_tool(A, &of("x")).await?;
        heard.push(flow.message().await?);
        heard.push(flow.message().await?);
        heard.push(flow.message().await?);
        Ok(heard)
    }
    let mut run = start(Workflow::new("t", "1", chat), ());
    run.send("one");
    run.send("two");
    run.send("three");
    run.tool_replies(A, String::new());
    assert!(!run.state().is_terminal());
    run.send("four");
    let heard = ["one", "two", "three", "four"];
    assert_eq!(run.output::<Vec<String>>().unwrap(), heard);
}

#[test]
fn a_signal_counts_that_came_before_it_was_waited_for() {
    const PAID: SignalName<u32> = SignalName::new("paid");
    async fn paid(flow: Flow, (): ()) -> Result<u32, Failure> {
        flow.call_tool(A, &of("x")).await?;
        let first = flow.signal(PAID).await?;
        let late = flow.signal(PAID).timeout(HOUR).await;
        assert_eq!(late.unwrap_err().code(), Some("timeout"));
        Ok(first + flow.signal(PAID).await?)
    }
    let mut run = start(Workflow::new("t", "1", paid), ());
    run.signal(PAID, 7);
    run.tool_replies(A, String::new());
    run.pass(HOUR);
    run.signal(PAID, 5);
    assert_eq!(run.output::<u32>().unwrap(), 12);
}

// --- Code that changed under a run ---

/// A director that is another one from some decision on.
#[derive(Clone)]
struct Deployed(Arc<Mutex<Workflow>>, Workflow);

impl Director for Deployed {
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

async fn ab(flow: Flow, (): ()) -> Result<String, Failure> {
    flow.call_tool(A, &of("x")).await?;
    flow.call_tool(B, &of("x")).await
}

/// `ab` with `a` answered, then this code instead, then `b`'s answer.
fn changed_to(new: Workflow) -> (TestRun, Arc<Mutex<Workflow>>) {
    let old = Workflow::new("t", "1", ab);
    let held = Arc::new(Mutex::new(old.clone()));
    let mut run = start(Deployed(held.clone(), old), ());
    run.tool_replies(A, String::new());
    *held.lock().unwrap() = new;
    run.tool_replies(B, "done".to_string());
    (run, held)
}

/// The gate it is parked at last.
fn parked_at(run: &TestRun) -> String {
    let mut gates = run.state().gates.iter().rev();
    let gate = gates.find(|open| is_parked_at(&open.gate.gate_id));
    gate.expect("it is parked").gate.gate_id.to_string()
}

fn problem(run: &TestRun) -> String {
    let gate = run
        .state()
        .gates
        .iter()
        .find(|g| is_parked_at(&g.gate.gate_id));
    let request = gate.and_then(|gate| gate.gate.request.clone());
    request.map_or("not parked".into(), |request| {
        serde_json::from_value::<Problem>(request["problem"].clone())
            .unwrap()
            .to_string()
    })
}

#[test]
fn code_that_no_longer_fits_parks_the_run_and_says_why() {
    async fn dropped(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(B, &of("x")).await
    }
    async fn between(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("x")).await?;
        flow.call_tool(C, &of("x")).await?;
        flow.call_tool(B, &of("x")).await
    }
    async fn other(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("y")).await?;
        flow.call_tool(B, &of("x")).await
    }
    async fn shorter(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("x")).await
    }
    let codes = [
        (
            Workflow::new("t", "1", dropped),
            "no longer comes to step a",
        ),
        (Workflow::new("t", "1", between), "now begins step c"),
        (Workflow::new("t", "1", other), "something else at step a"),
        (Workflow::new("t", "1", shorter), "now ends where"),
    ];
    for (code, says) in codes {
        let (mut run, held) = changed_to(code);
        println!("{}", problem(&run));
        assert!(problem(&run).contains(says), "{says}: {}", problem(&run));
        run.answer(&parked_at(&run), GateAnswer::approved());
        assert!(problem(&run).contains(says), "still parked");
        // The version it fits is deployed again.
        *held.lock().unwrap() = Workflow::new("t", "1", ab);
        run.answer(&parked_at(&run), GateAnswer::approved());
        assert_eq!(run.output::<String>().unwrap(), "done");
    }
}

#[test]
fn code_that_only_goes_on_differently_is_taken_up() {
    async fn longer(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("x")).retry(9, HOUR).await?;
        flow.call_tool(B, &of("x")).timeout(HOUR).await?;
        flow.call_tool(C, &of("x")).await
    }
    async fn swapped(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(B, &of("x")).await?;
        flow.call_tool(A, &of("x")).await
    }
    // `a` was answered before `b` was asked for, which this cannot follow.
    let (run, _) = changed_to(Workflow::new("t", "1", swapped));
    assert!(problem(&run).contains("no longer comes to step a"));
    let (mut run, _) = changed_to(Workflow::new("t", "1", longer));
    assert_eq!(problem(&run), "not parked");
    run.tool_replies(C, "more".to_string());
    assert_eq!(run.output::<String>().unwrap(), "more");
}

#[test]
fn a_parked_run_that_is_denied_fails() {
    async fn dropped(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(B, &of("x")).await
    }
    let (mut run, _) = changed_to(Workflow::new("t", "1", dropped));
    run.answer(&parked_at(&run), GateAnswer::denied("write it off"));
    assert_eq!(why(&run).code(), Some(CHANGED));
}

#[test]
fn what_comes_while_a_run_is_parked_is_not_lost() {
    async fn three(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let of = &of("x");
        let first = race(flow.call_tool(A, of), flow.call_tool(B, of)).await;
        Ok(vec![
            first.into_inner()?,
            flow.call_tool(C, of).await?,
            flow.message().await?,
        ])
    }
    async fn wrong(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        flow.call_tool(C, &of("other")).await.map(|c| vec![c])
    }
    let old = Workflow::new("t", "1", three);
    let held = Arc::new(Mutex::new(Workflow::new("t", "1", three)));
    let mut run = start(Deployed(held.clone(), old.clone()), ());
    *held.lock().unwrap() = Workflow::new("t", "1", wrong);
    // Both settle while nobody looks: `b` first, which then has won.
    run.tool_replies(B, "b".to_string());
    run.send("hello");
    run.tool_replies(A, "a".to_string());
    assert!(problem(&run).contains("step c"), "{}", problem(&run));
    *held.lock().unwrap() = old;
    run.answer(&parked_at(&run), GateAnswer::approved());
    assert_eq!(problem(&run), "not parked");
    run.tool_replies(C, "c".to_string());
    let gave = run.output::<Vec<String>>().unwrap();
    assert_eq!(gave, ["b", "c", "hello"]);
}

// --- What a function must not do ---

static COIN: AtomicUsize = AtomicUsize::new(0);

#[test]
#[should_panic(expected = "not deterministic")]
fn a_function_that_does_otherwise_each_time_is_caught_by_a_test_run() {
    async fn coin(flow: Flow, (): ()) -> Result<String, Failure> {
        let tool = if COIN.fetch_add(1, Ordering::SeqCst) == 0 {
            A
        } else {
            B
        };
        flow.call_tool(tool, &of("x")).await
    }
    start(Workflow::new("t", "1", coin), ());
}

#[tokio::test]
async fn a_function_that_does_otherwise_is_parked_by_a_runtime() {
    async fn clocked(flow: Flow, (): ()) -> Result<String, Failure> {
        static ASKED: AtomicUsize = AtomicUsize::new(0);
        let read = ASKED.fetch_add(1, Ordering::SeqCst).to_string();
        flow.call_tool(A, &of(&read)).await?;
        flow.message().await
    }
    let world = World::default();
    let clocked = Workflow::new("t", "1", clocked).tools(tools(&world, ""));
    let stores = Stores::in_memory();
    let runtime = || LocalRuntime::builder().stores(stores.clone());
    let first = runtime().build().unwrap();
    let run = first.start(&clocked, ()).run_id("r").await.unwrap();
    // The one it keeps is not asked twice.
    let report = run.settled().await.unwrap();
    assert!(report.gates.is_empty(), "{report:?}");
    first.shutdown().await;
    drop((run, first));

    let next = runtime().director(clocked).build().unwrap();
    let run = next.open("r").await.unwrap();
    run.send("again").await.unwrap();
    let report = run.settled().await.unwrap();
    assert!(is_parked_at(&report.gates[0].gate_id));
    println!("{:?}", report.gates[0].request);
}

#[tokio::test]
async fn a_wait_for_something_else_is_told_and_what_was_done_is_undone() {
    async fn slept(flow: Flow, beside: bool) -> Result<String, Failure> {
        let of = &of("x");
        flow.call_tool(A, of)
            .undo(|_| flow.call_tool(UN_A, of))
            .await?;
        if beside {
            let sleep = tokio::time::sleep(SECOND);
            return tokio::join!(flow.call_tool(B, of), sleep).0;
        }
        tokio::time::sleep(SECOND).await;
        Ok(String::new())
    }
    for beside in [false, true] {
        let mut run = start(Workflow::new("t", "1", slept), beside);
        run.tool_replies(A, String::new());
        assert_eq!(calls(&run), ["undo-a-1"]);
        run.tool_replies(UN_A, String::new());
        assert_eq!(why(&run).code(), Some("not-a-step"));
        assert!(why(&run).message.contains("flow.sleep"));
    }
}

#[test]
fn a_panic_ends_the_run_and_undoes_what_was_done() {
    async fn panics(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        let a = flow
            .call_tool(A, of)
            .undo(|_| flow.call_tool(UN_A, of))
            .await?;
        panic!("no {a}")
    }
    let mut run = start(Workflow::new("t", "1", panics), ());
    run.tool_replies(A, "way".to_string());
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("threw"));
    assert!(why(&run).message.ends_with("no way"));
}

// --- What the log holds ---

#[test]
fn a_sequence_records_its_steps_and_nothing_else() {
    let mut run = start(Workflow::new("t", "1", ab), ());
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    let kinds = kinds(&run);
    let kinds: Vec<_> = kinds.iter().map(String::as_str).collect();
    let step = |last| {
        [
            "step.started",
            "intent.tools.run",
            "outcome.tools.run",
            "step.completed",
            last,
        ]
    };
    assert_eq!(kinds[2..6], step("")[..4]);
    assert_eq!(kinds[6..], step("run.completed"));
}

// --- Everything at once, in any order ---

const GO: SignalName<u32> = SignalName::new("go");
const HELPER: DirectorName<String> = DirectorName::new("helper");

async fn everything(flow: Flow, n: u32) -> Result<String, Failure> {
    let undo = |tool, of: &Of| {
        flow.call_tool(tool, of)
            .retry(2, SECOND)
            .timeout(10 * SECOND)
    };
    let many = (0..n).map(|n| {
        let of = of(&n.to_string());
        flow.call_tool(A, &of)
            .retry(3, SECOND)
            .timeout(20 * SECOND)
            .undo(|_| undo(UN_A, &of))
    });
    let one = async {
        match race(flow.signal(GO), flow.sleep(30 * SECOND)).await {
            Either::Left(go) => go.map(|go| go.to_string()),
            Either::Right(()) => Ok("late".into()),
        }
    };
    let chat = async {
        let said = flow.within(40 * SECOND, flow.message()).await;
        let now = flow.now().await;
        Ok::<_, Failure>(format!("{:?} {now:?}", said.ok()))
    };
    let (many, one, chat) =
        tokio::try_join!(corbits_core::workflow::try_at_most(2, many), one, chat)?;
    let ask = Gate::approval("ok").expires_after(HOUR);
    let helped = flow.child(HELPER, &chat).retry(2, SECOND).timeout(HOUR);
    let asks = async {
        tokio::select! {
            biased;
            yes = flow.ask(ask) => yes.map(|yes| yes.is_approved()),
            said = flow.prompt("say yes", &one) => said.map(|said| said == "yes"),
        }
    };
    let (yes, helped) = tokio::join!(asks, helped);
    if !yes? {
        return Err(Failure::new("no", "they said"));
    }
    flow.call_tool(B, &of(&helped?))
        .undo(|_| undo(UN_B, &of("b")))
        .await?;
    flow.call_tool(C, &of(&many.join(","))).await
}

struct Dice(u64);

impl Dice {
    fn roll(&mut self, most: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 >> 33).unwrap() % most
    }
}

#[test]
fn whatever_comes_in_whatever_order_the_run_ends_and_never_parks() {
    let everything = Workflow::new("t", "1", everything).child(Agent::new("helper"));
    let mut ends = BTreeMap::<String, usize>::new();
    for seed in 1..=200_u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut run = start(everything.clone(), dice.roll(6));
        let mut asked = 0;
        while !run.state().is_terminal() {
            asked += 1;
            assert!(asked < 2_000, "{seed}: {:?}", run.report());
            assert_eq!(problem(&run), "not parked", "{seed}");
            let calls = run.tool_calls();
            let gate = !run.state().gates.is_empty();
            let helper = (run.state().children.values()).any(|c| c.status.is_none());
            let model = run.asked().iter().any(|a| a == "inference.complete");
            match dice.roll(14) {
                0..=5 if !calls.is_empty() => {
                    let call = &calls[dice.roll(calls.len())];
                    let step = call.id.rsplit_once('-').unwrap().0.to_string();
                    let tool = [A, B, C, UN_A, UN_B, UN_C].into_iter();
                    let tool = tool.into_iter().find(|t| t.as_str() == call.name);
                    let tool = tool.unwrap().at(step);
                    if dice.roll(5) == 0 {
                        run.tool_fails(tool, down());
                    } else {
                        run.tool_replies(tool, "ok".to_string());
                    }
                }
                6 | 7 if helper && dice.roll(4) == 0 => run.child_fails("helper", down()),
                6 | 7 if helper => run.child_replies("helper", "helped"),
                8 if gate && dice.roll(3) == 0 => run.answer("ok", GateAnswer::denied("no")),
                8 if gate => run.answer("ok", GateAnswer::approved()),
                9 if model && dice.roll(3) == 0 => run.model_replies(down()),
                9 if model => run.model_replies(say("yes")),
                10 => run.signal(GO, 1),
                11 => run.send("hi"),
                12 if dice.roll(20) == 0 => run.stop("enough"),
                12 if dice.roll(40) == 0 => run.cancel("enough"),
                _ => run.pass(Duration::from_secs(1 + dice.roll(20) as u64)),
            }
        }
        // What comes after the end changes nothing.
        let end = run.report().status;
        while let Some(call) = run.tool_calls().first().map(|call| call.id.clone()) {
            let (step, name) = (call.rsplit_once('-').unwrap().0, &run.tool_calls()[0].name);
            let tool = [A, B, C, UN_A, UN_B, UN_C]
                .into_iter()
                .find(|t| t.as_str() == name);
            run.tool_replies(tool.unwrap().at(step), String::new());
        }
        assert_eq!(run.report().status, end);
        let error = run.report().error;
        let code = error.map_or(format!("{end:?}"), |why| why.code().unwrap_or("?").into());
        assert_ne!(code, "director-error", "{seed}: {:?}", why(&run));
        *ends.entry(code).or_default() += 1;
    }
    println!("{ends:?}");
    assert!(ends.len() >= 6, "{ends:?}");
}

// --- What replay costs ---

/// A director that is timed.
#[derive(Clone)]
struct Timed(Workflow, Arc<Mutex<Vec<Duration>>>);

impl Director for Timed {
    fn director_ref(&self) -> &str {
        self.0.director_ref()
    }
    fn hash(&self) -> &str {
        self.0.hash()
    }
    fn tools(&self) -> &[Tool] {
        Director::tools(&self.0)
    }
    fn modules(&self) -> &[Arc<dyn corbits_core::modules::Module>] {
        self.0.modules()
    }
    fn decide(
        &self,
        state: &corbits_core::RunState,
        cause: &corbits_core::Cause,
    ) -> Result<Vec<corbits_core::Command>, corbits_core::DirectorError> {
        let begun = std::time::Instant::now();
        let decided = self.0.decide(state, cause);
        self.1.lock().unwrap().push(begun.elapsed());
        decided
    }
}

#[tokio::test]
#[ignore = "a measurement: run it with --release --nocapture"]
async fn what_a_long_run_costs() {
    async fn long(flow: Flow, (steps, at_once): (usize, usize)) -> Result<usize, Failure> {
        let steps: Vec<_> = (0..steps).map(|n| of(&n.to_string())).collect();
        let all = steps.iter().map(|step| flow.call_tool(A, step));
        Ok(at_most(at_once, all).await.len())
    }
    let quick = Tool::new(A, "", |given: Of| async move { Ok::<_, Failure>(given.of) });
    // A build that is not optimized shows as much with fewer.
    let most = if cfg!(debug_assertions) { 1_000 } else { 5_000 };
    for wide in [1, 10, usize::MAX] {
        for steps in [200, 1_000, 5_000].into_iter().filter(|n| *n <= most) {
            let at_once = steps.min(wide);
            let timed = Timed(
                Workflow::new("t", "1", long).tool(quick.clone()),
                Arc::default(),
            );
            let runtime = LocalRuntime::builder().build().unwrap();
            let begun = std::time::Instant::now();
            let run = runtime.start(&timed, (steps, at_once)).await.unwrap();
            assert_eq!(run.output::<usize>().await.unwrap(), steps);
            let whole = begun.elapsed();
            let events = run.events().await.unwrap().len();
            let decides = timed.1.lock().unwrap();
            let deciding: Duration = decides.iter().sum();
            let last = decides.last().unwrap();
            println!("{steps} steps, {at_once} at once: {events} events, whole {whole:?}, deciding {deciding:?}, the last {last:?}");
        }
    }
}

/// Another engine under the ref and hash of a workflow of this one, with a
/// module of the same name. It keeps a step in a form of its own.
#[derive(Clone)]
struct Another(String, Vec<Arc<dyn Module>>);

impl Another {
    fn of(workflow: &Workflow, version: u64) -> Self {
        let name = StateName::<Value>::new("durable");
        let module = ModuleOf::new(name, version).build().unwrap();
        Self(workflow.hash().into(), vec![module])
    }
}

impl Director for Another {
    fn director_ref(&self) -> &'static str {
        "t"
    }
    fn hash(&self) -> &str {
        &self.0
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.1
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        if let On::Started = run.on() {
            run.keep(StepName::new("a"), &"done".to_string());
        }
        run.finish()
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_in_a_format_of_another_release_is_refused_and_not_written_to() {
    let today = Workflow::new("t", "1", ab);
    let tomorrow = Another::of(&today, 2);
    let stores = Stores::in_memory();
    let builder = || LocalRuntime::builder().stores(stores.clone());
    let first = builder().build().unwrap();
    let run = first.start(&tomorrow, ()).run_id("r");
    let run = run.await.unwrap();
    run.settled().await.unwrap();
    let written = run.events().await.unwrap().len();
    first.shutdown().await;

    let next = builder().director(today.clone()).build().unwrap();
    let run = next.open("r").await.unwrap();
    run.send("go on").await.unwrap();
    let refused = tokio::time::timeout(HOUR, run.ended()).await.unwrap();
    assert_eq!(refused.unwrap_err().code(), Some("module-version"));
    assert_eq!(run.events().await.unwrap().len(), written);
    let why = Reading::of(&run.events().await.unwrap()).unwrap_err();
    assert_eq!(why.code(), Some("module-version"));
}

#[tokio::test(start_paused = true)]
async fn steps_another_engine_recorded_park_the_run() {
    let mine = Workflow::new("t", "1", ab);
    let stores = Stores::in_memory();
    let builder = || LocalRuntime::builder().stores(stores.clone());
    let first = builder().build().unwrap();
    let run = first.start(&Another::of(&mine, 1), ()).run_id("r");
    run.await.unwrap().settled().await.unwrap();
    first.shutdown().await;

    let next = builder().director(mine).build().unwrap();
    let run = next.open("r").await.unwrap();
    run.send("go on").await.unwrap();
    let report = tokio::time::timeout(HOUR, run.settled()).await.unwrap();
    let report = report.unwrap();
    assert_eq!(report.status, RunStatus::Running);
    assert!(is_parked_at(&report.gates[0].gate_id), "{report:?}");
    run.answer(&report.gates[0], GateAnswer::denied("not ours"))
        .await
        .unwrap();
    let report = run.ended().await.unwrap();
    assert_eq!(report.error.unwrap().code(), Some(CHANGED));
}

#[test]
fn the_engines_own_names_are_no_steps() {
    async fn asks(flow: Flow, (): ()) -> Result<bool, Failure> {
        let a = flow.message().named("undo-a");
        let asked = flow.ask(Gate::approval("durable-changed-1"));
        let (_, asked) = tokio::try_join!(a, asked)?;
        Ok(asked.is_approved())
    }
    let mut run = start(Workflow::new("t", "1", asks), ());
    assert_eq!(problem(&run), "not parked");
    assert!(run.state().step_phase("undo-a").is_none());
    let gate = run.report().gates[0].gate_id.to_string();
    assert!(!is_parked_at(&gate));
    run.answer(&gate, GateAnswer::approved());
    run.send("hello");
    assert_eq!(run.output(), Ok(true));
}
