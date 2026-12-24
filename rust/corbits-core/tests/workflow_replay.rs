//! What the replay engine must hold to whatever a workflow does with its
//! futures, and whatever comes for the run in between.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::event::{Decision, Payload};
use corbits_core::modules::{ModuleOf, OpName, StateName};
use corbits_core::node::Removal;
use corbits_core::state::StepPhase;
use corbits_core::testing::TestRun;
use corbits_core::workflow::{
    is_parked_at, race, DirectorName, Either, Problem, Reading, SignalName, NOT_CARRIED,
};
use corbits_core::{
    json, Agent, Cause, Command, Director, DirectorError, Failure, Flow, Gate, GateAnswer,
    LocalRuntime, RunState, RunStatus, Shaped, Stores, Tool, ToolName, Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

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
    let tools = [A, B, C, UN_A, UN_B].map(ToolName::as_str);
    TestRun::start_beside(tools, director, input)
}

type Do = ToolName<Of, String>;
const A: Do = ToolName::new("a");
const B: Do = ToolName::new("b");
const C: Do = ToolName::new("c");
const UN_A: Do = ToolName::new("un_a");
const UN_B: Do = ToolName::new("un_b");
const GO: SignalName<u32> = SignalName::new("go");
const KID: DirectorName<String> = DirectorName::new("kid");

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

fn phase(run: &TestRun, step: &str) -> Option<StepPhase> {
    run.state().step_phase(step)
}

/// The gate it is parked at last.
fn parked_at(run: &TestRun) -> String {
    let mut gates = run.state().gates.iter().rev();
    let gate = gates.find(|open| is_parked_at(&open.gate.gate_id));
    gate.expect("it is parked").gate.gate_id.to_string()
}

fn problem(run: &TestRun) -> String {
    let mut gates = run.state().gates.iter();
    let gate = gates.find(|open| is_parked_at(&open.gate.gate_id));
    let request = gate.and_then(|open| open.gate.request.clone());
    request.map_or("not parked".into(), |request| {
        serde_json::from_value::<Problem>(request["problem"].clone())
            .unwrap()
            .to_string()
    })
}

// --- Waits without an end ---

#[test]
fn a_wait_of_over_a_hundred_years_is_refused_where_it_is_asked_for() {
    async fn forever(flow: Flow, (): ()) -> Result<u32, Failure> {
        let refused = flow.sleep(Duration::MAX).step().await.unwrap_err();
        assert_eq!(refused.code(), Some("threw"));
        let refused = flow.signal(GO).timeout(Duration::MAX).await;
        assert!(refused.unwrap_err().message.contains("100 years"));
        flow.signal(GO).timeout(24 * 365 * 100 * HOUR).await
    }
    let mut run = start(Workflow::new("t", "1", forever), ());
    run.signal(GO, 7);
    assert_eq!(problem(&run), "not parked");
    assert_eq!(run.output::<u32>(), Ok(7));
    // Neither is a step of the log.
    assert_eq!(run.state().steps.len(), 1);
}

// --- What came early, and whoever waited first ---

#[test]
fn a_signal_whose_waiter_lost_in_the_same_decision_is_the_next_ones() {
    async fn twice(flow: Flow, (): ()) -> Result<u32, Failure> {
        flow.call_tool(A, &of("x")).await?;
        let first = race(flow.now(), flow.signal(GO)).await;
        assert!(matches!(first, Either::Left(_)));
        flow.signal(GO).await
    }
    let mut run = start(Workflow::new("t", "1", twice), ());
    run.signal(GO, 7);
    run.tool_replies(A, String::new());
    assert_eq!(run.output::<u32>(), Ok(7));
}

#[test]
fn a_message_whose_waiter_lost_in_the_same_decision_is_the_next_ones() {
    async fn both(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(A, &of("x")).await?;
        let loses = async {
            let first = race(flow.now(), flow.message()).await;
            matches!(first, Either::Left(_))
        };
        let (lost, said) = tokio::join!(loses, flow.message());
        assert!(lost);
        said
    }
    let mut run = start(Workflow::new("t", "1", both), ());
    run.send("hello");
    run.tool_replies(A, String::new());
    assert_eq!(run.output(), Ok("hello".to_string()));
}

#[test]
fn what_comes_between_two_tries_of_a_wait_is_the_second_ones() {
    async fn patient(flow: Flow, (): ()) -> Result<(String, u32), Failure> {
        let said = flow.message().timeout(HOUR).retry(2, HOUR).await?;
        Ok((said, flow.signal(GO).timeout(HOUR).retry(2, HOUR).await?))
    }
    let mut run = start(Workflow::new("t", "1", patient), ());
    run.pass(HOUR + SECOND);
    run.send("hello");
    assert_eq!(phase(&run, "message"), Some(StepPhase::Scheduled));
    run.pass(HOUR);
    assert_eq!(phase(&run, "message"), Some(StepPhase::Completed));
    run.pass(HOUR + SECOND);
    run.signal(GO, 7);
    run.pass(HOUR);
    assert_eq!(run.output(), Ok(("hello".to_string(), 7)));
}

#[test]
fn messages_go_to_those_who_wait_in_the_order_they_began_to() {
    async fn many(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let named = |n: u32| flow.message().named(format!("m{}", 20 - n));
        let all = (0..12).map(named).chain((0..12).map(|_| flow.message()));
        let all = corbits_core::workflow::at_most(24, all).await;
        all.into_iter().collect()
    }
    let mut run = start(Workflow::new("t", "1", many), ());
    let said: Vec<_> = (0..24).map(|n| n.to_string()).collect();
    for said in &said {
        run.send(said);
    }
    assert_eq!(run.output::<Vec<String>>().unwrap(), said);
}

// --- Undos ---

/// `b` is let go under way with an undo, which `flow` makes.
async fn let_go<O: serde::de::DeserializeOwned + 'static>(
    flow: Flow,
    limit: Option<Duration>,
    undo: impl FnOnce(&Flow) -> corbits_core::workflow::Step<O>,
) -> Result<String, Failure> {
    let of = &of("x");
    let b = flow.call_tool(B, of).undo(|_| undo(&flow));
    let b = match limit {
        Some(limit) => b.timeout(limit),
        None => b,
    };
    tokio::try_join!(flow.call_tool(A, of), b).map(|both| both.0)
}

#[test]
fn an_undo_that_has_an_undo_is_refused_before_anything_is_done() {
    async fn twice(flow: Flow, (): ()) -> Result<(), Failure> {
        let of = &of("x");
        let undo = flow.call_tool(UN_A, of).undo(|_| flow.call_tool(C, of));
        flow.call_tool(A, of).undo(|_| undo).await.map(drop)
    }
    let run = start(Workflow::new("t", "1", twice), ());
    assert!(calls(&run).is_empty(), "{:?}", calls(&run));
    assert!(why(&run).message.contains("un_a has an undo itself"));
}

#[test]
fn a_child_that_was_let_go_is_undone_and_so_is_one_that_was_cut_off() {
    async fn parent(flow: Flow, (): ()) -> Result<String, Failure> {
        let kid = flow.child(KID, "go");
        let kid = kid.undo(|_| flow.call_tool(UN_A, &of("x")));
        flow.within(HOUR, kid).await?
    }
    let parent = Workflow::new("t", "1", parent).child(Agent::new("kid"));
    let mut run = start(parent.clone(), ());
    run.pass(HOUR);
    assert!(calls(&run).is_empty(), "the child may be at it yet");
    run.child_cancelled("kid");
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("timeout"));
    // Nobody asked it to stop, so it undid nothing.
    let mut run = start(parent, ());
    run.child_cancelled("kid");
    assert_eq!(calls(&run), ["undo-kid-1"]);
    run.tool_replies(UN_A, String::new());
    assert_eq!(why(&run).code(), Some("child-cancelled"));
}

#[test]
fn undos_run_in_the_reverse_of_the_order_the_steps_began() {
    async fn branches(flow: Flow, (): ()) -> Result<(), Failure> {
        let step = |name: &str| {
            let undo = flow.call_tool(UN_A, &of(name)).named(format!("un-{name}"));
            flow.call_tool(A, &of(name)).named(name).undo(|_| undo)
        };
        let branch = |first: &str, second: &str| {
            let (first, second) = (step(first), step(second));
            async {
                first.await?;
                second.await
            }
        };
        tokio::try_join!(branch("l1", "l2"), branch("r1", "r2"))?;
        Err(down())
    }
    let mut run = start(Workflow::new("t", "1", branches), ());
    for step in ["r1", "r2", "l1", "l2"] {
        run.tool_replies(A.at(step), String::new());
    }
    // `l2` began last, though `l1` began first of all.
    for undo in ["undo-l2-1", "undo-r2-1", "undo-r1-1", "undo-l1-1"] {
        assert_eq!(calls(&run), [undo]);
        run.tool_replies(UN_A, String::new());
    }
    assert_eq!(why(&run).code(), Some("down"));
}

#[test]
fn a_cancelled_run_that_was_parked_has_left_only_what_it_did() {
    async fn wrong(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(C, &of("x")).await
    }
    async fn two(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        flow.call_tool(A, of)
            .undo(|_| flow.call_tool(UN_A, of))
            .await?;
        flow.call_tool(B, of)
            .undo(|_| flow.call_tool(UN_B, of))
            .await
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", two));
    *held.lock().unwrap() = Workflow::new("t", "1", wrong);
    run.tool_replies(A, String::new());
    run.cancel("enough");
    let left = Reading::of(run.events());
    assert_eq!(left.unwrap().owed, ["a"], "b was never called");
}

// --- How a run ends ---

#[test]
fn a_child_nobody_served_fails_its_parent_and_says_so() {
    async fn parent(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.child(KID, &"go".to_string()).await
    }
    let parent = Workflow::new("t", "1", parent).child(Agent::new("kid"));
    let mut run = start(parent, ());
    let unserved = Failure::new("schedule-to-start-exceeded", "nobody took it");
    run.child_fails("kid", unserved);
    assert_eq!(why(&run).code(), Some("child-failed"));
    assert!(why(&run).message.contains("nobody took it"));
}

// --- Futures that are polled and then something else ---

#[test]
fn a_step_that_began_cannot_be_changed() {
    async fn late(flow: Flow, undo: bool) -> Result<String, Failure> {
        let of = &of("x");
        let mut step = flow.call_tool(A, of);
        let () = race(&mut step, flow.sleep(SECOND)).await.right();
        if undo {
            step.undo(|_| flow.call_tool(UN_A, of)).await
        } else {
            flow.call_tool(B, of).undo(|_| step).await
        }
    }
    for undo in [false, true] {
        let mut run = start(Workflow::new("t", "1", late), undo);
        run.pass(SECOND);
        // An undo that is dropped without a word would never be made.
        assert_eq!(why(&run).code(), Some("threw"), "{:?}", calls(&run));
        assert!(why(&run).message.contains("began"), "{}", why(&run));
    }
}

trait Right<B> {
    fn right(self) -> B;
}

impl<A, B> Right<B> for Either<A, B> {
    fn right(self) -> B {
        match self {
            Either::Left(_) => panic!("the first one won"),
            Either::Right(b) => b,
        }
    }
}

#[test]
fn a_step_held_across_a_loop_gives_its_answer_when_it_is_asked() {
    async fn held(flow: Flow, (): ()) -> Result<String, Failure> {
        let mut said = String::new();
        let mut slow = Box::pin(flow.call_tool(A, &of("slow")));
        let never = flow.call_tool(C, &of("never"));
        for n in 0..3 {
            match race(slow.as_mut(), flow.sleep(SECOND)).await {
                Either::Left(slow) => return slow,
                Either::Right(()) => said += &flow.call_tool(B, &of(&n.to_string())).await?,
            }
        }
        drop(never);
        Ok(said + &slow.await?)
    }
    let mut run = start(Workflow::new("t", "1", held), ());
    for n in 0..3 {
        run.pass(SECOND);
        assert_eq!(calls(&run).len(), if n < 2 { 2 } else { 1 });
        if n == 2 {
            run.tool_replies(B, "2".to_string());
        } else {
            run.tool_replies(B, n.to_string());
        }
        if n == 1 {
            run.pass(SECOND);
            run.tool_replies(A, "slow".to_string());
            break;
        }
    }
    // `a` came while `b` was asked, and nobody looked at it before then.
    run.tool_replies(B, "2".to_string());
    assert_eq!(run.output(), Ok("012slow".to_string()));
}

// --- Two gates of one name ---

#[test]
fn gates_open_at_once_have_ids_of_their_own() {
    async fn gates(flow: Flow, (): ()) -> Result<usize, Failure> {
        let ask = |gate, step| flow.ask(Gate::approval(gate)).named(step);
        let (a, b, c) = tokio::join!(ask("x", "one"), ask("y", "two"), ask("x", "y"));
        Ok([a, b, c].into_iter().flatten().count())
    }
    let mut run = start(Workflow::new("t", "1", gates), ());
    let gates = run.state().gates.iter();
    let gates: Vec<_> = gates.map(|open| open.gate.gate_id.to_string()).collect();
    assert_eq!(gates.len(), 3, "{:?}", run.report().error);
    for gate in gates {
        run.answer(&gate, GateAnswer::approved());
    }
    assert_eq!(run.output::<usize>(), Ok(3));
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
    fn directors(&self) -> &[Arc<dyn Director>] {
        self.1.directors()
    }
    fn modules(&self) -> &[Arc<dyn corbits_core::modules::Module>] {
        self.1.modules()
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        self.0.lock().unwrap().decide(state, cause)
    }
}

fn deployed(first: Workflow) -> (TestRun, Arc<Mutex<Workflow>>) {
    let held = Arc::new(Mutex::new(first.clone()));
    (start(Deployed(held.clone(), first), ()), held)
}

#[test]
fn code_that_waits_for_what_was_let_go_parks_the_run() {
    async fn raced(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        let _ = race(flow.call_tool(A, of), flow.call_tool(B, of)).await;
        flow.call_tool(C, of).await
    }
    async fn wants_a(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        flow.call_tool(B, of).await?;
        flow.call_tool(C, of).await?;
        flow.call_tool(A, of).await
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", raced));
    run.tool_replies(B, String::new());
    *held.lock().unwrap() = Workflow::new("t", "1", wants_a);
    run.tool_replies(C, String::new());
    assert!(problem(&run).contains("step a"), "{}", problem(&run));
}

#[test]
fn code_that_waits_at_once_for_what_came_in_turn_parks_the_run() {
    async fn in_turn(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        flow.call_tool(A, of).await?;
        flow.call_tool(B, of).await?;
        flow.call_tool(C, of).await
    }
    async fn at_once(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        flow.call_tool(C, of).await?;
        tokio::try_join!(flow.call_tool(A, of), flow.call_tool(B, of)).map(|both| both.0)
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", in_turn));
    run.tool_replies(A, String::new());
    run.tool_replies(B, String::new());
    *held.lock().unwrap() = Workflow::new("t", "1", at_once);
    run.tool_replies(C, String::new());
    assert!(problem(&run).contains("step a"), "{}", problem(&run));
}

#[test]
fn code_that_lets_go_of_what_the_log_waits_for_parks_the_run() {
    async fn keeps(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        let mut a = flow.call_tool(A, of);
        let _ = race(&mut a, flow.call_tool(B, of)).await;
        flow.call_tool(C, of).await?;
        a.await
    }
    async fn drops(flow: Flow, (): ()) -> Result<String, Failure> {
        let of = &of("x");
        let _ = race(flow.call_tool(A, of), flow.call_tool(B, of)).await;
        flow.call_tool(C, of).await
    }
    for late in [false, true] {
        let (mut run, held) = deployed(Workflow::new("t", "1", keeps));
        run.tool_replies(B, String::new());
        if late {
            run.tool_replies(A, "a".to_string());
        }
        *held.lock().unwrap() = Workflow::new("t", "1", drops);
        run.tool_replies(C, String::new());
        if late {
            // `a` was answered, so there was nothing left to let go.
            assert_eq!(run.output(), Ok(String::new()));
            continue;
        }
        assert!(problem(&run).contains("step a"), "{}", problem(&run));
        *held.lock().unwrap() = Workflow::new("t", "1", keeps);
        run.answer(&parked_at(&run), GateAnswer::approved());
        run.tool_replies(A, "a".to_string());
        assert_eq!(run.output(), Ok("a".to_string()));
    }
}

#[test]
fn a_wrong_deploy_does_not_lose_a_child_that_is_tried_again() {
    async fn hands_on(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.child(KID, &"go".to_string()).retry(3, HOUR).await
    }
    let without = Workflow::new("t", "1", hands_on);
    let (mut run, held) = deployed(without.clone().child(Agent::new("kid")));
    let right = std::mem::replace(&mut *held.lock().unwrap(), without);
    run.child_fails("kid", Failure::new("down", "no answer"));
    run.pass(HOUR);
    let failed = run.state().steps["kid"].error.clone().unwrap();
    assert_eq!(failed.code(), Some(NOT_CARRIED));
    // The function waits for the step the log holds, and nothing is parked.
    assert_eq!(run.report().gates, []);
    *held.lock().unwrap() = right;
    run.pass(2 * HOUR);
    run.child_replies("kid", "done");
    assert_eq!(run.output(), Ok("done".to_string()));
}

#[test]
fn a_step_the_log_holds_goes_on_in_code_without_what_it_took() {
    const COUNT: OpName<u64, u64> = OpName::new("tally", "count");
    type Gave = (u64, String, Option<String>);
    async fn counts(flow: Flow, (): ()) -> Result<Gave, Failure> {
        let first = flow.call_op(COUNT, &1).await?;
        let grown = flow.child(KID, &"go".to_string()).await?;
        let again = flow.call_op(COUNT, &2).await;
        let refused = again.err().and_then(|why| why.code().map(String::from));
        Ok((first, grown, refused))
    }
    let tally = ModuleOf::new(StateName::<Value>::new("tally"), 1);
    let tally = tally.op(COUNT, |_, _| {}).build().unwrap();
    let without = Workflow::new("t", "1", counts);
    let with = without.clone().module(tally).child(Agent::new("kid"));
    let (mut run, held) = deployed(with);
    run.op_replies(COUNT, 7);
    *held.lock().unwrap() = without;
    // The op that is done and the child under way are the log's; the op that
    // is new is refused.
    run.child_replies("kid", "grown");
    let gave = run.output::<Gave>().unwrap();
    assert_eq!(gave, (7, "grown".into(), Some(NOT_CARRIED.into())));
}

#[test]
fn a_child_is_tried_again_whatever_the_code_now_asks_for() {
    async fn parent(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.child(KID, &"go".to_string()).retry(2, SECOND).await
    }
    async fn wrong(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.call_tool(C, &of("x")).await
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", parent).child(Agent::new("kid")));
    *held.lock().unwrap() = Workflow::new("t", "1", wrong).child(Agent::new("kid"));
    run.child_fails("kid", down());
    run.pass(SECOND);
    run.child_replies("kid", "grown");
    assert!(problem(&run).contains("step c"), "{}", problem(&run));
    *held.lock().unwrap() = Workflow::new("t", "1", parent).child(Agent::new("kid"));
    run.answer(&parked_at(&run), GateAnswer::approved());
    assert_eq!(run.output(), Ok("grown".to_string()));
}

#[test]
fn a_step_that_failed_while_the_run_was_parked_and_is_let_go_is_not_undone() {
    async fn races(flow: Flow, (): ()) -> Result<(), Failure> {
        let undo = flow.call_tool(B, &of("undo"));
        let raced = flow.call_tool(A, &of("a")).undo(|_| undo);
        let _ = race(flow.call_tool(C, &of("c")), raced).await;
        Err(Failure::new("fails", "as it is to"))
    }
    async fn wrong(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.call_tool(UN_A, &of("x")).await.map(drop)
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", races));
    *held.lock().unwrap() = Workflow::new("t", "1", wrong);
    run.tool_replies(C, "won".to_string());
    run.tool_fails(A, Failure::new("refused", "no"));
    *held.lock().unwrap() = Workflow::new("t", "1", races);
    run.answer(&parked_at(&run), GateAnswer::approved());
    assert_eq!(run.output::<()>().unwrap_err().code(), Some("fails"));
    assert!(run.state().step_phase("undo-a").is_none(), "{run:?}");
}

#[test]
fn a_time_limit_may_be_changed_while_an_undo_waits() {
    async fn limited<const SECONDS: u64>(flow: Flow, (): ()) -> Result<String, Failure> {
        let limit = Some(Duration::from_secs(SECONDS));
        let_go(flow, limit, |flow| flow.call_tool(UN_B, &of("x"))).await
    }
    let (mut run, held) = deployed(Workflow::new("t", "1", limited::<60>));
    run.tool_fails(A, down());
    *held.lock().unwrap() = Workflow::new("t", "1", limited::<90>);
    run.tool_replies(B, String::new());
    run.tool_replies(UN_B, String::new());
    assert_eq!(problem(&run), "not parked");
    assert_eq!(why(&run).code(), Some("down"));
}

// --- What is handed over the first time is what every replay hands over ---

#[test]
fn a_number_is_the_same_live_and_replayed() {
    use corbits_core::modules::{ModuleOf, OpName, StateName};
    const COUNT: OpName<Value, u64> = OpName::new("tally", "count");
    async fn counts(flow: Flow, (): ()) -> Result<(u64, f64), Failure> {
        let count = flow.call_op(COUNT, &json!({})).await?;
        let echoed = flow.call_tool(A, &of(&count.to_string())).await?;
        Ok((count, echoed.parse().unwrap()))
    }
    let tally = ModuleOf::new(StateName::<Value>::new("tally"), 1).op(COUNT, |_, _| {});
    let counts = Workflow::new("t", "1", counts).module(tally.build().unwrap());
    let mut run = start(counts, ());
    // Past 2^53, which the log holds as the nearest double.
    run.op_replies(COUNT, 9_007_199_254_740_993);
    run.tool_replies(A, "0.1".to_string());
    assert_eq!(problem(&run), "not parked");
    assert_eq!(run.output(), Ok((9_007_199_254_740_992_u64, 0.1)));
}

#[tokio::test(start_paused = true)]
async fn what_is_too_large_for_an_event_is_the_same_after_a_take_over() {
    async fn large(flow: Flow, size: usize) -> Result<usize, Failure> {
        let said = flow.call_tool(A, &of(&"n".repeat(size))).await?;
        let more = race(flow.sleep(HOUR), flow.message()).await;
        assert!(matches!(more, Either::Left(())));
        let told = flow.message().await?;
        let back = flow.call_tool(B, &of(&(said.clone() + &told))).await?;
        Ok(back.len() - said.len())
    }
    let tool = |name: Do| {
        Tool::new(
            name,
            "",
            |given: Of| async move { Ok::<_, Failure>(given.of) },
        )
    };
    let large = Workflow::new("t", "1", large).tools([tool(A), tool(B)]);
    let clock = corbits_core::testing::tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    let build = || {
        let builder = LocalRuntime::builder().stores(stores.clone());
        let builder = builder.clock(clock.clone()).director(large.clone());
        builder.build().unwrap()
    };
    let first = build();
    let run = first.start(&large, 200_000).run_id("r").await.unwrap();
    tokio::time::sleep(SECOND).await;
    first.shutdown().await;
    drop(run);
    let next = build();
    let run = next.open("r").await.unwrap();
    tokio::time::sleep(2 * HOUR).await;
    run.send("m".repeat(300_000)).await.unwrap();
    assert_eq!(run.output::<usize>().await.unwrap(), 300_000);
}

#[tokio::test(start_paused = true)]
async fn what_was_erased_of_an_ended_run_is_said_to_be_missing() {
    async fn large(flow: Flow, (): ()) -> Result<(), Failure> {
        let undo = flow.call_tool(UN_A, &of("undo"));
        flow.call_tool(A, &of(&"n".repeat(200_000)))
            .undo(|_| undo)
            .await?;
        flow.message().await.map(drop)
    }
    let tool = |name: Do| {
        Tool::new(
            name,
            "",
            |given: Of| async move { Ok::<_, Failure>(given.of) },
        )
    };
    let large = Workflow::new("t", "1", large).tools([tool(A), tool(UN_A)]);
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&large, ()).await.unwrap();
    run.settled().await.unwrap();
    run.cancel("enough").await.unwrap();
    run.ended().await.unwrap();
    let left = Reading::of(&run.events().await.unwrap());
    assert_eq!(left.unwrap().owed, ["a"]);

    let events = run.events().await.unwrap();
    let started = events.iter().find(|event| {
        matches!(&event.payload, Payload::Decision(Decision::StepStarted(step)) if *step.step_id == *"a")
    });
    let value = serde_json::from_value(serde_json::json!({
        "seq": started.unwrap().seq, "path": "/input/ref",
    }));
    let erased = Removal::Named {
        values: vec![value.unwrap()],
        principal: None,
    };
    let stop = CancellationToken::new();
    let node = runtime.node();
    node.remove(run.id(), &erased, &stop).await.unwrap();
    let events = run.events().await.unwrap();
    let left = Reading::of(&events).unwrap();
    assert_eq!(left.unread, ["a"]);
}

#[tokio::test(start_paused = true)]
async fn a_runtime_takes_the_longest_wait_there_is() {
    async fn waits(flow: Flow, (): ()) -> Result<String, Failure> {
        match race(flow.sleep(24 * 365 * 100 * HOUR), flow.message()).await {
            Either::Left(()) => Err(Failure::new("over", "it cannot be")),
            Either::Right(said) => said,
        }
    }
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&Workflow::new("t", "1", waits), ()).await;
    let run = run.unwrap();
    tokio::time::sleep(HOUR).await;
    run.send("go").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "go");
}

// --- Whoever decides, and however often ---

#[test]
fn a_decision_is_the_same_on_any_thread_and_after_one_that_panicked() {
    #[derive(Debug, Serialize)]
    struct Picky(String);
    impl<'de> Deserialize<'de> for Picky {
        fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
            let said = String::deserialize(from)?;
            assert_ne!(said, "bad", "not this");
            Ok(Self(said))
        }
    }
    const UNDO: ToolName<Of, Picky> = ToolName::new("un_a");
    async fn picky(flow: Flow, (): ()) -> Result<Vec<String>, Failure> {
        let of = &of("x");
        let a = flow.call_tool(A, of).undo(|_| flow.call_tool(UNDO, of));
        let b = flow.call_tool(B, of).undo(|_| flow.call_tool(UN_B, of));
        tokio::try_join!(a, b)?;
        Err(down())
    }
    let picky = Workflow::new("t", "1", picky);
    let mut run = start(picky.clone(), ());
    run.tool_replies(B, String::new());
    let state = run.state().clone();
    let at = run.events().last().unwrap().at.clone();
    let cause = Cause::Started { at };
    let once = |state: &RunState| format!("{:?}", picky.decide(state, &cause));
    let first = once(&state);
    std::thread::scope(|threads| {
        for _ in 0..8 {
            threads.spawn(|| {
                for _ in 0..50 {
                    assert_eq!(once(&state), first);
                }
            });
        }
    });
    run.tool_replies(A, String::new());
    assert_eq!(calls(&run), ["undo-b-1"]);
    run.tool_replies(UN_B, String::new());
    // What an undo gave is nobody's to read.
    run.tool_replies("un_a", "bad".to_string());
    assert_eq!(why(&run).code(), Some("down"), "{}", why(&run));
    assert_eq!(once(&state), first);
}

#[test]
fn a_stop_that_comes_with_a_kept_signal_and_a_group_leaves_nothing_behind() {
    async fn busy(flow: Flow, (): ()) -> Result<u32, Failure> {
        let of = &of("x");
        flow.call_tool(A, of)
            .undo(|_| flow.call_tool(UN_A, of))
            .await?;
        let (go, _) = tokio::join!(flow.signal(GO), flow.message().timeout(HOUR));
        go
    }
    let mut run = start(Workflow::new("t", "1", busy), ());
    run.tool_replies(A, String::new());
    run.stop("enough");
    assert_eq!(run.state().signals.awaited, []);
    assert!(run.state().timers.iter().all(|timer| timer.fired));
    run.signal(GO, 1);
    run.tool_replies(UN_A, String::new());
    assert_eq!(run.state().status.status, RunStatus::Failed);
    let abandoned = |p: &Payload| matches!(p, Payload::Decision(Decision::SignalAbandoned(_)));
    assert!(run.events().iter().any(|event| abandoned(&event.payload)));
}
