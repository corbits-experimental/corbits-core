//! What a workflow does where it once did wrong, or could not say.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::modules::{reduce_with, Module, ModuleOf, OpName, StateName};
use corbits_core::testing::TestRun;
use corbits_core::workflow::{
    first, Given, Misfit, Phase, Reading, Why, INVALID_ARGUMENTS, NOT_CARRIED,
};
use corbits_core::{
    json, tool, Agent, Director, DirectorFn, DirectorName, Failure, Flow, Gate, GateAnswer,
    LocalRuntime, RunState, RunStatus, Shaped, SignalName, Stores, WaitingOn, Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const HOUR: Duration = Duration::from_secs(3600);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Payment {
    id: String,
}

/// Charges the card.
#[tool]
async fn charge(cents: u32) -> Result<Payment, Failure> {
    let id = format!("P-{cents}");
    Ok(Payment { id })
}

/// Pays back what was charged, if anything was.
#[tool]
async fn refund(cents: u32, payment: Given<Payment>) -> Result<(), Failure> {
    assert!(cents > 0, "{payment:?}");
    Ok(())
}

fn why(run: &TestRun) -> Failure {
    run.output::<Value>().unwrap_err()
}

fn undone(run: &TestRun) -> Value {
    let calls = run.tool_calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(calls[0].name, refund::NAME);
    json!(calls[0].arguments)
}

/// Charges, with an undo that is given the payment, and waits for a word.
async fn order(flow: Flow, cents: u32) -> Result<String, Failure> {
    let charge = flow.call(charge { cents }).timeout(HOUR);
    let charge = charge.undo(|payment| refund { cents, payment });
    charge.await?;
    flow.message().await
}

fn orders() -> Workflow {
    Workflow::new("shop/order", "1", order).tools([charge::tool(), refund::tool()])
}

fn paid() -> Payment {
    Payment { id: "P-1".into() }
}

// --- What an undo is given ---

#[test]
fn an_undo_is_given_what_its_step_gave() {
    let mut run = TestRun::start(orders(), 5);
    run.tool_replies(charge::TOOL, paid());
    run.stop("sold out");
    assert_eq!(
        undone(&run),
        json!({ "cents": 5, "payment": { "id": "P-1" } })
    );
    run.tool_replies(refund::TOOL, ());
    assert_eq!(why(&run).code(), Some("stopped"));
    assert_eq!(why(&run).message, "sold out");
}

#[test]
fn an_undo_of_what_nobody_knows_the_end_of_is_given_nothing() {
    let mut run = TestRun::start(orders(), 5);
    run.tool_fails(charge::TOOL, Failure::new("interrupted", "it died"));
    assert_eq!(undone(&run), json!({ "cents": 5 }));
}

#[test]
fn an_undo_waits_for_the_call_it_undoes_and_is_given_its_late_answer() {
    let mut run = TestRun::start(orders(), 5);
    run.stop("sold out");
    let reading = Reading::of(run.events()).unwrap();
    assert_eq!(reading.phase, Phase::Undoing);
    assert_eq!(reading.error.unwrap().code(), Some("stopped"));
    assert_eq!(
        (reading.owed, reading.unanswered),
        (vec!["charge".into()], vec!["charge".into()])
    );
    run.tool_replies(charge::TOOL, paid());
    assert_eq!(undone(&run)["payment"], json!({ "id": "P-1" }));
}

#[test]
fn an_undo_is_made_again_when_its_process_died() {
    let mut run = TestRun::start(orders(), 5);
    run.tool_replies(charge::TOOL, paid());
    run.stop("sold out");
    // Its tool does not say it is idempotent: every undo is.
    run.tool_fails(refund::TOOL, Failure::new("interrupted", "it died"));
    run.pass(Duration::from_secs(1));
    run.tool_replies(refund::TOOL, ());
    assert_eq!(why(&run).code(), Some("stopped"));
}

// --- What cannot be sent ---

/// What the op `tally:count` takes.
#[derive(Serialize, Deserialize, Shaped)]
struct By {
    by: u64,
}

const KID: DirectorName<String> = DirectorName::new("kid");

#[test]
fn a_child_the_workflow_was_not_given_is_refused_and_the_rest_is_undone() {
    async fn hands_on(flow: Flow, (): ()) -> Result<String, Failure> {
        let undo = flow.call(refund {
            cents: 5,
            payment: Given::default(),
        });
        flow.call(charge { cents: 5 }).undo(|_| undo).await?;
        flow.child(KID, &"go".to_string()).retry(9, HOUR).await
    }
    let hands_on = Workflow::new("t", "1", hands_on).tools([charge::tool(), refund::tool()]);
    let mut run = TestRun::start(hands_on, ());
    run.tool_replies(charge::TOOL, paid());
    run.tool_replies(refund::TOOL, ());
    assert_eq!(why(&run).code(), Some("not-carried"));
    assert!(why(&run).message.contains(".child(..)"), "{}", why(&run));
}

fn tallies() -> Arc<dyn Module> {
    let count = OpName::<By, u64>::new("tally", "count");
    let tally = ModuleOf::new(StateName::<Value>::new("tally"), 1);
    tally.op(count, |_, _| {}).build().unwrap()
}

#[tokio::test(start_paused = true)]
async fn an_op_cut_off_is_answered_though_the_next_code_has_no_such_module() {
    const COUNT: OpName<By, u64> = OpName::new("tally", "count");
    async fn counts(flow: Flow, (): ()) -> Result<Option<String>, Failure> {
        let counted = flow.call_op(COUNT, &By { by: 1 }).await;
        Ok(counted.err().and_then(|why| why.code().map(String::from)))
    }
    let lean = Workflow::new("t", "1", counts);
    let whole = lean.clone().module(tallies());
    let stores = Stores::in_memory();
    let first = LocalRuntime::builder().stores(stores.clone());
    let hangs = |_: By, _| std::future::pending::<Result<u64, Failure>>();
    let first = first.op(COUNT, hangs).build().unwrap();
    let run = first.start(&whole, ()).run_id("r").await.unwrap();
    tokio::time::sleep(HOUR).await;
    first.shutdown().await;
    drop((run, first));
    let next = LocalRuntime::builder().stores(stores).director(lean);
    let next = next.build().unwrap();
    let run = next.open("r").await.unwrap();
    let gave = run.output::<Option<String>>().await.unwrap();
    assert_eq!(gave.as_deref(), Some("interrupted"));
}

#[test]
fn an_op_the_module_would_not_take_is_refused_and_the_code_says_why() {
    const COUNT: OpName<Value, u64> = OpName::new("tally", "count");
    const LOSE: OpName<Value, u64> = OpName::new("tally", "lose");
    async fn counts(flow: Flow, is_known: bool) -> Result<u64, Failure> {
        let undo = flow.call(refund {
            cents: 5,
            payment: Given::default(),
        });
        flow.call(charge { cents: 5 }).undo(|_| undo).await?;
        let op = if is_known { COUNT } else { LOSE };
        match flow.call_op(op, &json!({ "by": "one" })).await {
            Err(why) if why.code() == Some(NOT_CARRIED) => {
                Err(Failure::new("no-such-op", why.message))
            }
            Err(why) if why.code() == Some(INVALID_ARGUMENTS) => {
                Err(Failure::new("bad-order", why.message))
            }
            counted => counted,
        }
    }
    let count = OpName::<By, u64>::new("tally", "count");
    let tally = ModuleOf::new(StateName::<Value>::new("tally"), 1);
    let tally = tally.op(count, |_, _| {}).build().unwrap();
    let counts = Workflow::new("t", "1", counts).tools([charge::tool(), refund::tool()]);
    let counts = counts.module(tally);
    let told = [
        (
            "bad-order",
            r#"tally:count does not take this: by must be an integer from 0 to 9007199254740991 (was "one")"#,
        ),
        (
            "no-such-op",
            r#"the director of this run carries no op "tally:lose": the module the workflow was given has none of that name: deploy one that has it"#,
        ),
    ];
    for (is_known, (code, message)) in [true, false].into_iter().zip(told) {
        let mut run = TestRun::start(counts.clone(), is_known);
        run.tool_replies(charge::TOOL, paid());
        run.tool_replies(refund::TOOL, ());
        assert_eq!(why(&run), Failure::new(code, message));
        // Nothing of it is in the log: the function was told at once.
        assert_eq!(run.state().steps.len(), 2);
    }
}

#[test]
fn a_run_is_taken_over_by_code_with_a_module_it_has_yet_to_declare() {
    const COUNT: OpName<By, u64> = OpName::new("tally", "count");
    async fn old(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.call(charge { cents: 5 }).await.map(drop)
    }
    async fn new(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.call(charge { cents: 5 }).await?;
        flow.call_op(COUNT, &By { by: 1 }).await.map(drop)
    }
    let tally = ModuleOf::new(StateName::<Value>::new("tally"), 1);
    let tally = tally.op(COUNT, |_, _| {}).build().unwrap();
    let old = Workflow::new("t", "1", old).tool(charge::tool());
    let mut run = TestRun::start(old.clone(), ());
    run.tool_replies(charge::TOOL, paid());
    // As it stood when it had paid and not yet ended.
    let events = run.events().iter();
    let events = events.take_while(|event| event.payload.kind() != "durable:ended");
    let modules: Vec<&dyn Module> = old.modules().iter().map(AsRef::as_ref).collect();
    let mut state = RunState::default();
    for event in events {
        reduce_with(&mut state, &modules, event).unwrap();
    }
    let without = Workflow::new("t", "2", new).tool(charge::tool());
    assert_eq!(
        without.fits(&state),
        Ok(()),
        "it handles the refusal as it likes"
    );
    assert_eq!(without.module(tally).fits(&state), Ok(()));
}

// --- A run that waits for a person's word, or a parked one's ---

#[tokio::test(start_paused = true)]
async fn a_message_awaited_beside_a_timer_is_waited_for_in_a_child_too() {
    async fn asks(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.within(HOUR, flow.message()).await?
    }
    async fn hands_on(flow: Flow, (): ()) -> Result<String, Failure> {
        const ASKS: DirectorName<(), String> = DirectorName::new("asks");
        flow.child(ASKS, &()).await
    }
    let asks = Workflow::new("asks", "1", asks);
    let hands_on = Workflow::new("hands-on", "1", hands_on).child(asks.clone());
    let runtime = LocalRuntime::builder().build().unwrap();
    for workflow in [asks, hands_on] {
        let run = runtime.start(&workflow, ()).await.unwrap();
        let settled = tokio::time::timeout(HOUR / 2, run.settled()).await;
        let report = settled.expect("it waits for a word").unwrap();
        assert_eq!(report.waiting_on, Some(WaitingOn::Message));
        assert_eq!(report.status, RunStatus::Running);
    }
}

#[tokio::test(start_paused = true)]
async fn a_call_under_way_beside_a_message_is_still_waited_for() {
    /// Takes its time.
    #[tool]
    async fn slow() -> Result<(), Failure> {
        tokio::time::sleep(HOUR / 4).await;
        Ok(())
    }
    async fn both(flow: Flow, (): ()) -> Result<(), Failure> {
        let limited = flow.call(slow {}).timeout(HOUR);
        tokio::try_join!(limited, flow.message()).map(drop)
    }
    let runtime = LocalRuntime::builder().build().unwrap();
    let both = Workflow::new("t", "1", both).tool(slow::tool());
    let run = runtime.start(&both, ()).await.unwrap();
    let begun = tokio::time::Instant::now();
    let report = run.settled().await.unwrap();
    assert_eq!(report.waiting_on, Some(WaitingOn::Message));
    assert!(begun.elapsed() >= HOUR / 4);
}

#[tokio::test(start_paused = true)]
async fn a_live_run_is_stopped_with_a_reason_and_undoes_what_it_did() {
    /// Pays back.
    #[tool(name = "refund")]
    async fn pays_back(
        #[with] told: Arc<Mutex<Vec<u32>>>,
        cents: u32,
        payment: Given<Payment>,
    ) -> Result<(), Failure> {
        assert_eq!(payment.known().unwrap().id, "P-5");
        told.lock().unwrap().push(cents);
        Ok(())
    }
    let told: Arc<Mutex<Vec<u32>>> = Arc::default();
    let order = Workflow::new("shop/order", "1", order);
    let order = order.tools([charge::tool(), pays_back::tool(told.clone())]);
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&order, 5).await.unwrap();
    run.settled().await.unwrap();
    run.stop("the shop closes").await.unwrap();
    let ended = run.ended().await.unwrap().error.unwrap();
    assert_eq!(
        (ended.code(), &*ended.message),
        (Some("stopped"), "the shop closes")
    );
    assert_eq!(*told.lock().unwrap(), [5]);
    let late = run.stop("again").await.unwrap_err();
    assert_eq!(late.code(), Some("run-ended"));

    let agent = runtime
        .start(&DirectorFn::new("d", "1", |_| Ok(())), "hi")
        .await
        .unwrap();
    agent.settled().await.unwrap();
    let refused = agent.stop("x").await.unwrap_err();
    assert_eq!(refused.code(), Some("unknown-module"));
}

// --- Saved logs held against new code ---

const PAID: SignalName<u32> = SignalName::new("paid");

#[test]
fn a_saved_run_says_whether_new_code_fits_it_and_what_differs() {
    async fn other(flow: Flow, cents: u32) -> Result<String, Failure> {
        flow.call(charge { cents: cents + 1 }).await?;
        flow.message().await
    }
    async fn longer(flow: Flow, cents: u32) -> Result<String, Failure> {
        flow.call(charge { cents }).retry(9, HOUR).await?;
        flow.message().timeout(HOUR).await?;
        flow.signal(PAID).await.map(|n| n.to_string())
    }
    async fn elsewhere(flow: Flow, cents: u32) -> Result<String, Failure> {
        flow.message().await?;
        flow.call(charge { cents }).await.map(|paid| paid.id)
    }
    let mut run = TestRun::start(orders(), 5);
    run.tool_replies(charge::TOOL, paid());
    assert_eq!(orders().fits(run.state()), Ok(()));
    assert_eq!(Workflow::new("t", "2", longer).fits(run.state()), Ok(()));

    let other = Workflow::new("t", "2", other);
    let misfit = other.fits(run.state()).unwrap_err();
    let Misfit::Changed { problem, asked, .. } = &misfit else {
        panic!("{misfit}")
    };
    let asked = asked.as_ref().expect("it asks for something else");
    assert_eq!(
        (&problem.why, problem.step.as_deref()),
        (&Why::Asks, Some("charge"))
    );
    assert_eq!(asked.was["call"]["with"], json!({ "cents": 5 }));
    assert_eq!(asked.now["call"]["with"], json!({ "cents": 6 }));
    assert!(misfit.to_string().contains(r#"{"cents":6}"#), "{misfit}");

    // Whoever holds it as any director is told the same.
    let held: Arc<dyn Director> = Arc::new(other.clone());
    assert_eq!(held.fits(run.state()), Err(misfit));

    // One that begins another step says which the log has there.
    let elsewhere = Workflow::new("t", "2", elsewhere);
    let misfit = elsewhere.fits(TestRun::start(orders(), 5).state());
    let words = "the workflow now begins step message where the log has step charge";
    assert_eq!(misfit.unwrap_err().to_string(), words);

    // Its function is over, and its undos are the log's.
    run.stop("enough");
    assert_eq!(other.fits(run.state()), Ok(()));
    run.tool_replies(refund::TOOL, ());
    assert_eq!(other.fits(run.state()), Ok(()));

    let agents = TestRun::start(Agent::new("a").conversation(), "hi");
    let unread = other.fits(agents.state()).unwrap_err();
    assert!(matches!(unread, Misfit::Unread(_)), "{unread}");
}

#[test]
fn a_run_fits_where_it_stands_in_a_race_and_beside_a_gate() {
    async fn asks(flow: Flow, (): ()) -> Result<usize, Failure> {
        let gate = |name: &str| flow.ask(Gate::approval(name).reason("may I?"));
        let (at, answer) = first(["a", "b", "c"].map(gate)).await;
        assert!(answer?.is_approved());
        flow.signal(PAID).await?;
        Ok(at)
    }
    let asks = Workflow::new("t", "1", asks);
    let mut run = TestRun::start(asks.clone(), ());
    assert_eq!(run.report().gates.len(), 3);
    assert_eq!(asks.fits(run.state()), Ok(()));
    run.answer("b", GateAnswer::approved());
    assert!(run.report().gates.is_empty());
    assert_eq!(asks.fits(run.state()), Ok(()));
    run.signal(PAID, 1);
    assert_eq!(run.output(), Ok(1));
}
