//! That a `TestRun` is the run an executor makes of the same story, and that
//! it says what is wrong with a director, or with the test of one.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use std::time::Duration;

use corbits_core::director::Director;
use corbits_core::event::input::ChildStatus;
use corbits_core::event::port::Recorded;
use corbits_core::event::shapes::{ContentBlock, ResultContent};
use corbits_core::event::{Answer, Call, Event, Input, IsoTime, Issued, Payload, PortResult};
use corbits_core::modules::{EventName, InputName, Module, ModuleOf, OpName, StateName};
use corbits_core::testing::{call_tool, say, tokio_clock, Reply, Scripted, TestRun};
use corbits_core::{
    json, tool, Agent, Command, DirectorError, DirectorFn, DirectorName, Draft, Failure, Flow,
    Gate, GateAnswer, LocalRuntime, On, Run, RunStatus, Shaped, SignalName, StepName, ToolAnswer,
    ToolName, WaitingOn, Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
/// When a `TestRun` starts, and what it calls its run.
const START: &str = "2026-01-01T00:00:00Z";
const RUN: &str = "test-run";

fn director(
    decide: impl Fn(&mut Draft<'_>) -> Result<(), DirectorError> + Send + Sync + 'static,
) -> DirectorFn {
    DirectorFn::new("test/director", "1", decide)
}

// --- The same log as an executor's ---

/// The log, with each id that was made up named for the event it first is in.
fn written(events: &[Event]) -> Vec<Value> {
    fn renamed(value: &mut Value, names: &HashMap<String, String>) {
        match value {
            Value::String(text) => {
                if let Some(name) = names.get(text) {
                    text.clone_from(name);
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| renamed(item, names)),
            Value::Object(fields) => fields.values_mut().for_each(|item| renamed(item, names)),
            _ => {}
        }
    }
    let mut names = HashMap::new();
    let mut log = Vec::new();
    for event in events {
        let mut event = json!(event);
        event.as_object_mut().unwrap().shift_remove("actor");
        let (seq, kind) = (event["seq"].clone(), event["kind"].to_string());
        let mut made = vec![event["id"].clone()];
        // A node's ids and a director's are theirs to choose, and compared.
        if kind.starts_with("\"input.") {
            made.push(event["data"]["inputId"].clone());
            made.push(event["data"]["signalId"].clone());
        }
        if kind.starts_with("\"intent.") && kind.contains(':') {
            made.push(event["data"]["intentId"].clone());
        }
        for (nth, id) in made.iter().enumerate() {
            let id = id.as_str().filter(|id| !id.starts_with('_'));
            if let Some(id) = id {
                names.insert(id.to_string(), format!("#{seq}.{nth}"));
            }
        }
        renamed(&mut event, &names);
        log.push(event);
    }
    log
}

fn content_of(content: &ResultContent) -> ToolAnswer {
    match content {
        ResultContent::Text(text) => text.clone().into(),
        ResultContent::Structured(object) => Value::Object(object.clone()).into(),
        ResultContent::Blocks(blocks) => blocks.clone().into(),
    }
}

/// Tells a `TestRun` of `director` what the run of `log` was told, each thing
/// at its time.
fn told(director: impl Director + 'static, input: impl Serialize, log: &[Event]) -> TestRun {
    let ms = |at: &IsoTime| corbits_core::time::instant_ms(at).unwrap();
    let mut run = TestRun::start(director, input);
    let mut now = ms(&IsoTime::new(START).unwrap());
    let mut asked = HashMap::new();
    for event in log {
        // The timers fire of themselves.
        let passed = u64::try_from(ms(&event.at) - now).unwrap();
        now = ms(&event.at);
        run.pass(Duration::from_millis(passed));
        match &event.payload {
            Payload::Intent(intent) => {
                asked.insert(intent.intent_id.clone(), intent.call.clone());
            }
            Payload::Input(input) => match input {
                Input::Message(said) => run.send(said.message.content.as_deref().unwrap()),
                Input::Answer(said) => run.answer(&said.gate_id, said.answer.clone()),
                Input::Signal(said) => run.signal(&said.signal_name, &said.payload),
                Input::Cancel(said) => run.cancel(&said.reason),
                Input::ChildEnded(said) => {
                    let id = said.child_run_id.clone();
                    let child = run.state().children[&id].step_id.clone().unwrap();
                    match said.end.status {
                        ChildStatus::Completed => {
                            let output = said.end.output.as_ref().unwrap();
                            run.child_replies(&child, corbits_core::refs::ref_value(output));
                        }
                        ChildStatus::Failed => {
                            run.child_fails(&child, said.end.error.clone().unwrap());
                        }
                        ChildStatus::Cancelled => {
                            run.child_cancelled(&child);
                        }
                    }
                }
                _ => {}
            },
            Payload::ModuleInput(input) => {
                assert_eq!(input.module.as_str(), "stock");
                run.send_input(
                    COUNTED,
                    &serde_json::from_value(input.data.clone()).unwrap(),
                );
            }
            Payload::Outcome(outcome) => match (&asked[&outcome.intent_id], &outcome.answer) {
                (_, Answer::Module { result, .. }) => match result {
                    PortResult::Ok(output) => {
                        run.op_replies(ORDER, serde_json::from_value(output.clone()).unwrap());
                    }
                    PortResult::Err(why) => run.op_fails(ORDER, why.clone()),
                },
                (Call::Kernel(Issued::ToolsRun(asked)), Answer::Kernel(answer)) => {
                    let name: &'static str = asked.call.name.clone().leak();
                    let tool = ToolName::<Value, ToolAnswer>::new(name).at(asked.call.id.clone());
                    match answer.result() {
                        PortResult::Ok(Recorded::ToolsRun(output)) => {
                            let result = &output.result;
                            if result.is_error == Some(true) {
                                let why = result.error.as_ref();
                                let mut failure = Failure::new("", result_text(&result.content));
                                failure.code = why.map(|why| why.code.clone());
                                run.tool_fails(tool, failure);
                            } else {
                                run.tool_replies(tool, content_of(&result.content));
                            }
                        }
                        PortResult::Err(why) => run.tool_fails(tool, why.clone()),
                        PortResult::Ok(_) => unreachable!(),
                    }
                }
                (Call::Kernel(Issued::AccessDecide(_)), _) => run.allow(),
                (_, Answer::Kernel(answer)) => match answer.result() {
                    PortResult::Ok(Recorded::InferenceComplete(output)) => {
                        run.model_replies(reply_of(&output.turn.content));
                    }
                    PortResult::Err(why) => run.model_replies(why.clone()),
                    PortResult::Ok(_) => unreachable!(),
                },
            },
            _ => {}
        }
    }
    run
}

fn result_text(content: &ResultContent) -> String {
    match content {
        ResultContent::Text(text) => text.clone(),
        _ => unreachable!("an error is told in words"),
    }
}

fn reply_of(blocks: &[ContentBlock]) -> Reply {
    let replies = blocks.iter().map(|block| match block {
        ContentBlock::ToolCall {
            name, arguments, ..
        } => call_tool(name.clone(), arguments),
        block => match block.clone() {
            ContentBlock::Text { text, .. } => say(text),
            _ => unreachable!(),
        },
    });
    replies.reduce(Reply::and).unwrap()
}

/// Has a runtime run `director` while `person` does what callers do, and a
/// `TestRun` told the same: their logs are one.
async fn same<D, F, Fut>(
    runtime: corbits_core::local::LocalRuntimeBuilder,
    director: D,
    input: impl Serialize + Clone,
    person: F,
) -> Vec<Event>
where
    D: Director + Clone + 'static,
    F: FnOnce(Run) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let runtime = runtime.clock(tokio_clock(START)).build().unwrap();
    let run = runtime.start(&director, input.clone()).run_id(RUN);
    let run = run.await.unwrap();
    person(run.clone()).await;
    run.ended().await.unwrap();
    let log = run.events().await.unwrap();
    let rehearsed = told(director, input, &log);
    let (executed, rehearsed) = (written(&log), written(rehearsed.events()));
    for (executed, rehearsed) in executed.iter().zip(&rehearsed) {
        assert_eq!(executed, rehearsed);
    }
    assert_eq!(executed.len(), rehearsed.len());
    log
}

fn has(log: &[Event], kind: &str) -> bool {
    log.iter().any(|event| event.payload.kind() == kind)
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Stock {
    counted: u32,
    ordered: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
struct Pieces {
    pieces: u32,
}

const STOCK: StateName<Stock> = StateName::new("stock");
const FOUND: EventName<Pieces> = EventName::new("stock", "found");
const COUNTED: InputName<Pieces> = InputName::new("stock", "counted");
const ORDER: OpName<Pieces, Pieces> = OpName::new("stock", "order");

fn stock() -> Arc<dyn Module> {
    let stock = ModuleOf::new(STOCK, 1)
        .event(FOUND, |stock, Pieces { pieces }| stock.counted += pieces)
        .input(COUNTED, |stock, Pieces { pieces }| stock.counted += pieces)
        .op(ORDER, |stock, _| stock.ordered += 1);
    stock.build().unwrap()
}

/// Packs.
#[tool]
fn pack(item: String) -> Result<String, Failure> {
    if item == "anvil" {
        return Err(Failure::new("too-heavy", "it is an anvil"));
    }
    Ok(format!("box of {item}"))
}

/// Unpacks.
#[tool]
fn unpack(parcel: String) {
    drop(parcel);
}

/// The shape of a box.
#[tool]
fn measure(parcel: String) -> Pieces {
    Pieces {
        pieces: u32::try_from(parcel.len()).unwrap(),
    }
}

const BOSS: &str = "boss";
const KID: &str = "kid";
const LATE: &str = "late";
const PACKED: StepName<String> = StepName::new("packed");
const PAID: SignalName<u32> = SignalName::new("paid");

/// Doubles what it is given, or fails.
fn doubles() -> DirectorFn {
    DirectorFn::new("test/doubles", "1", |run| {
        let n: u32 = run.input()?;
        if n == 13 {
            return Err(Failure::new("unlucky", "thirteen").into());
        }
        run.complete(n * 2);
        Ok(())
    })
}

/// Is told nearly everything a director can be.
fn busy() -> DirectorFn {
    let busy = director(|run| {
        match run.on() {
            On::Started => {
                run.set_timer(LATE, HOUR);
                run.call(pack { item: run.input()? });
            }
            On::ToolReply(pack::NAME, reply) => {
                let parcel = reply.read(pack::TOOL)?;
                run.keep(PACKED, &parcel);
                run.open_gate(Gate::approval(BOSS).expires_after(MINUTE));
            }
            On::Expired(gate) => {
                run.close_gate(gate);
                run.open_gate(Gate::approval(BOSS));
            }
            On::Answer(gate, answer) => {
                run.close_gate(gate);
                if !answer.is_approved() {
                    run.start_child(KID, &doubles(), 13);
                    return Ok(());
                }
                run.start_child(KID, &doubles(), 21);
            }
            On::ChildReply(KID, reply) => {
                let pieces = reply.read::<u32>()?;
                run.record(FOUND, &Pieces { pieces });
                run.call_op(ORDER, &Pieces { pieces });
                if let Some(paid) = run.await_signal(PAID)? {
                    run.record(FOUND, &Pieces { pieces: paid });
                }
            }
            On::OpReply(reply) => {
                reply.read(ORDER)?;
                run.await_input(COUNTED);
            }
            On::Signal("paid", paid) => {
                paid.read(PAID)?;
            }
            On::ModuleInput(input) if input.is(COUNTED) => run.turn(
                corbits_core::event::shapes::Turn::user("Count.", run.now().clone()),
            ),
            On::Message(_) | On::Cancelled => run.clear_timer(LATE),
            On::Timer(LATE) => run.complete(run.module_state(STOCK)?),
            _ => {}
        }
        Ok(())
    });
    let busy = busy.tools([pack::tool(), unpack::tool()]);
    busy.child(doubles()).module(stock())
}

async fn orders(order: Pieces) -> Result<Pieces, Failure> {
    if order.pieces > 100 {
        return Err(Failure::new("too-many", "not that many"));
    }
    Ok(order)
}

fn runtime() -> corbits_core::local::LocalRuntimeBuilder {
    LocalRuntime::builder().op(ORDER, orders)
}

#[tokio::test(start_paused = true)]
async fn a_director_told_of_everything_writes_the_log_an_executor_does() {
    let log = same(runtime(), busy(), "lamp", |run| async move {
        tokio::time::sleep(2 * MINUTE).await;
        run.answer(BOSS, GateAnswer::approved()).await.unwrap();
        run.settled().await.unwrap();
        run.signal(PAID, 7).await.unwrap();
        // It waits for the count, an hour's timer or not.
        let report = run.settled().await.unwrap();
        assert_eq!(report.waiting_on, Some(WaitingOn::Input));
        let count = Pieces { pieces: 5 };
        run.send_input(COUNTED, &count).await.unwrap();
    })
    .await;
    for kind in [
        "input.timer",
        "input.answer",
        "input.childEnded",
        "outcome.stock:order",
        "signal.awaited",
        "signal.abandoned",
        "input.stock:counted",
        "step.completed",
        "run.completed",
    ] {
        assert!(has(&log, kind), "{kind}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_failure_ends_a_run_as_an_executor_ends_it() {
    let nobody = |_: Run| async {};
    let log = same(runtime(), busy(), "anvil", nobody).await;
    let last = json!(log.last().unwrap());
    assert_eq!(last["data"]["error"]["code"], "too-heavy");

    let denied = same(runtime(), busy(), "lamp", |run| async move {
        run.settled().await.unwrap();
        run.answer(BOSS, GateAnswer::denied("no")).await.unwrap();
    });
    let last = json!(denied.await.last().unwrap());
    assert_eq!(last["data"]["error"]["code"], "unlucky");

    let throws = director(|run| run.input::<u32>().map(|_| ()).map_err(Into::into));
    let log = same(runtime(), throws, "no number", nobody).await;
    let last = json!(log.last().unwrap());
    assert_eq!(last["data"]["error"]["code"], "director-error");

    let undeclared = director(|run| {
        run.record(FOUND, &Pieces { pieces: 1 });
        Ok(())
    });
    let log = same(runtime(), undeclared, (), nobody).await;
    let last = json!(log.last().unwrap());
    assert_eq!(last["data"]["error"]["code"], "invalid-commands");
}

#[tokio::test(start_paused = true)]
async fn a_cancel_ends_a_run_as_an_executor_ends_it() {
    let log = same(runtime(), busy(), "lamp", |run| async move {
        run.settled().await.unwrap();
        run.cancel("enough").await.unwrap();
    });
    let log = log.await;
    assert!(has(&log, "timer.cleared") && has(&log, "run.cancelled"));
}

#[tokio::test(start_paused = true)]
async fn an_agent_writes_the_log_an_executor_does() {
    let agent = Agent::new("packer").system_prompt("Pack.").conversation();
    let agent = agent
        .tool(pack::tool().needs_approval())
        .tool(measure::tool());
    let mut overloaded = Failure::new("overloaded", "later");
    overloaded.retryable = Some(true);
    let model = Scripted::new([
        call_tool("pack", json!({ "item": "lamp" }))
            .and(call_tool("measure", json!({ "parcel": "none" }))),
        call_tool("pack", json!({ "item": "anvil" })),
        call_tool("pack", json!({ "itme": "lamp" })),
        call_tool("ship", json!({})),
        Reply::from(overloaded),
        say("Packed."),
        say("Bye."),
    ]);
    let runtime = LocalRuntime::builder().inference(model);
    let log = same(runtime, agent, "Pack a lamp.", |run| async move {
        let mut report = run.settled().await.unwrap();
        while let Some(gate) = report.gates.first() {
            run.answer(gate, GateAnswer::approved()).await.unwrap();
            report = run.settled().await.unwrap();
        }
        assert_eq!(report.reply.as_deref(), Some("Packed."));
        run.send("Thanks.").await.unwrap();
        run.settled().await.unwrap();
        run.cancel("done").await.unwrap();
    });
    let log = log.await;
    assert!(has(&log, "outcome.access.decide") && has(&log, "input.timer"));
}

const DOUBLES: DirectorName<u32, u32> = DirectorName::new("test/doubles");

async fn ships(flow: Flow, item: String) -> Result<Pieces, Failure> {
    let parcel = flow
        .call(pack { item })
        .retry(2, MINUTE)
        .undo(|_| {
            flow.call(unpack {
                parcel: "it".into(),
            })
        })
        .await?;
    let (sizes, twice) = tokio::try_join!(
        flow.call(measure { parcel }),
        flow.child(DOUBLES, &4).named("kid"),
    )?;
    flow.sleep(MINUTE).await;
    let extra = flow.call_op(ORDER, &sizes).await?;
    let counted = flow.receive(COUNTED).await?;
    let boss = Gate::approval(BOSS).expires_after(HOUR);
    if !flow.ask(boss).await?.is_approved() {
        return Err(Failure::new("not-approved", "the boss said no"));
    }
    let paid = flow.signal(PAID).await?;
    let said = flow.message().await?;
    let word: String = flow.prompt("Say a word.", said).await?;
    let sum = [extra.pieces, counted.pieces, paid, twice];
    let pieces = sum.iter().sum::<u32>() + u32::try_from(word.len()).unwrap();
    Ok(Pieces { pieces })
}

fn shipping() -> Workflow {
    let tools = [pack::tool(), unpack::tool(), measure::tool()];
    let ships = Workflow::new("test/ships", "1", ships).tools(tools);
    ships.child(doubles()).module(stock())
}

#[tokio::test(start_paused = true)]
async fn a_workflow_writes_the_log_an_executor_does() {
    let runtime = || runtime().inference(Scripted::new([say("box")]));
    let log = same(runtime(), shipping(), "lamp", |run| async move {
        run.settled().await.unwrap();
        let count = Pieces { pieces: 5 };
        run.send_input(COUNTED, &count).await.unwrap();
        run.settled().await.unwrap();
        run.answer(BOSS, GateAnswer::approved()).await.unwrap();
        run.settled().await.unwrap();
        run.signal(PAID, 7).await.unwrap();
        run.settled().await.unwrap();
        run.send("What is it?").await.unwrap();
    });
    let last = json!(log.await.last().unwrap());
    assert_eq!(last["kind"], "run.completed", "{last}");

    // Its retries are spent, and nothing is there to undo.
    let log = same(runtime(), shipping(), "anvil", |_| async {}).await;
    assert!(has(&log, "step.attemptScheduled") && has(&log, "run.failed"));

    // Nobody answers, and the first step is undone.
    let log = same(runtime(), shipping(), "lamp", |run| async move {
        run.settled().await.unwrap();
        let count = Pieces { pieces: 5 };
        run.send_input(COUNTED, &count).await.unwrap();
    });
    let log = log.await;
    let last = json!(log.last().unwrap());
    assert_eq!(last["kind"], "run.failed", "{last}");
    assert!(json!(log).to_string().contains("\"unpack\""));
}

// --- What a TestRun is told, and what it says ---

#[test]
fn a_test_is_the_person_the_model_the_tools_and_the_clock() {
    let mut run = TestRun::start(busy(), "lamp");
    assert_eq!(run.asked(), ["tools.run"]);
    assert_eq!(run.called(pack::TOOL)[0].item, "lamp");
    assert_eq!(run.tool_calls()[0].name, pack::NAME);
    assert_eq!(run.commands().len(), 2, "a timer and a call");
    run.tool_replies(pack::NAME, "box");
    run.answer(BOSS, GateAnswer::approved());
    run.child_replies(KID, 42);
    assert_eq!(run.asked(), ["stock:order"]);
    run.signal(PAID, 7);
    run.op_replies(ORDER, Pieces { pieces: 42 });
    assert_eq!(run.report().waiting_on, Some(WaitingOn::Input));
    run.send_input(COUNTED, &Pieces { pieces: 5 });
    assert_eq!(run.report().waiting_on, Some(WaitingOn::Timer));
    assert!(!run.is_stuck());
    run.pass(HOUR);
    let stock = Stock {
        counted: 47,
        ordered: 2,
    };
    assert_eq!(run.output(), Ok(stock));
    assert_eq!(run.state().head, run.events().len() as u64);
}

#[test]
fn a_test_makes_everything_fail() {
    let asked = |run: &mut TestRun| {
        run.tool_replies(pack::TOOL, "box".into());
        run.answer(BOSS, GateAnswer::approved());
    };
    let code = |run: &TestRun| run.output::<Stock>().unwrap_err().code.unwrap();

    let mut run = TestRun::start(busy(), "lamp");
    run.tool_fails(pack::TOOL, Failure::new("too-heavy", "no"));
    assert_eq!(code(&run), "too-heavy");

    let mut run = TestRun::start(busy(), "lamp");
    asked(&mut run);
    run.child_fails(KID, Failure::new("unlucky", "no"));
    assert_eq!(code(&run), "unlucky");

    let mut run = TestRun::start(busy(), "lamp");
    asked(&mut run);
    run.child_cancelled(KID);
    assert_eq!(code(&run), "child-cancelled");

    let mut run = TestRun::start(busy(), "lamp");
    asked(&mut run);
    run.child_replies(KID, 1);
    run.op_fails(ORDER, Failure::new("too-many", "no"));
    assert_eq!(code(&run), "too-many");

    let mut run = TestRun::start(busy(), "lamp");
    run.cancel("enough");
    assert_eq!(run.report().status, RunStatus::Cancelled);
    assert_eq!(code(&run), "cancelled");
}

#[test]
fn a_test_is_the_model_and_the_policy_of_an_agent() {
    let agent = Agent::new("packer").tool(pack::tool());
    let mut run = TestRun::start(agent, "Pack.");
    let anvil = || call_tool("pack", json!({ "item": "anvil" }));
    run.model_replies(anvil());
    run.deny("not today");
    run.model_replies(anvil());
    run.allow();
    run.tool_fails(pack::TOOL, Failure::new("too-heavy", "it is an anvil"));
    run.model_replies("I could not.");
    assert_eq!(run.output(), Ok("I could not.".to_string()));
    let said = json!(run.state().conversation).to_string();
    // As the tool's function says it, and not as a call that broke.
    assert!(
        said.contains("not today") && said.contains(r#""text":"it is an anvil""#),
        "{said}"
    );
}

/// What a test that does this panics with.
fn panics(test: impl FnOnce()) -> String {
    let said = catch_unwind(AssertUnwindSafe(test)).expect_err("it passes");
    match said.downcast::<String>() {
        Ok(said) => *said,
        Err(said) => said.downcast::<&str>().unwrap().to_string(),
    }
}

fn says(what: &str, parts: &[&str]) {
    for part in parts {
        assert!(what.contains(part), "{part:?} is not in: {what}");
    }
}

#[test]
fn a_misspelled_arm_explains_itself() {
    let misspelled = director(|run| {
        match run.on() {
            On::Started => run.start_child(KID, &doubles(), 1),
            On::ChildReply("kdi", reply) => run.complete(reply.read::<u32>()?),
            _ => {}
        }
        Ok(())
    });
    let why = panics(|| {
        let mut run = TestRun::start(misspelled.child(doubles()), ());
        run.child_replies(KID, 2);
        assert!(run.is_stuck());
        let _ = run.output::<u32>();
    });
    says(
        &why,
        &[
            "no output yet: the run waits for nothing",
            r#"On::ChildReply("kid", reply)"#,
            "decided nothing",
            "spelled as here",
        ],
    );
}

#[test]
fn a_failure_nobody_heeds_explains_itself() {
    let heedless = director(|run| {
        match run.on() {
            On::Started => run.call(pack { item: "x".into() }),
            On::ToolReply(pack::NAME, reply) if reply.read(pack::TOOL).is_ok() => run.complete(()),
            _ => {}
        }
        Ok(())
    });
    let why = panics(|| {
        let mut run = TestRun::start(heedless.tool(pack::tool()), ());
        run.tool_fails(pack::TOOL, Failure::new("too-heavy", "an anvil"));
        run.output::<()>().unwrap();
    });
    let told = r#"On::ToolReply("pack", reply), which failed: too-heavy: an anvil"#;
    says(&why, &[told, "decided nothing"]);
}

/// Writes a draft, and answers something else.
#[derive(Clone)]
struct Unfinished;

impl Director for Unfinished {
    fn director_ref(&self) -> &'static str {
        "test/unfinished"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn decide(
        &self,
        state: &corbits_core::RunState,
        cause: &corbits_core::Cause,
    ) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        run.complete(1);
        Ok(Vec::new())
    }
}

#[test]
fn a_draft_that_is_not_finished_explains_itself() {
    let why = panics(|| drop(TestRun::start(Unfinished, ()).output::<u32>()));
    says(&why, &["On::Started", "`run.finish()`"]);
}

#[test]
fn a_reply_of_another_type_explains_itself() {
    let mut run = TestRun::start(busy(), "lamp");
    run.tool_replies("pack", json!({ "box": 1 }));
    let why = run.output::<Stock>().unwrap_err();
    assert_eq!(why.code(), Some("unexpected-output"));
    says(&why.message, &["the result of pack", "expected a string"]);

    let echo = director(|run| {
        run.complete("seven");
        Ok(())
    });
    let why = panics(|| drop(TestRun::start(echo, ()).output::<u32>()));
    says(
        &why,
        &["the run's output", "expected u32", r#"It is "seven""#],
    );

    let mut run = TestRun::start(busy(), "lamp");
    run.tool_replies(pack::TOOL, "box".into());
    run.answer(BOSS, GateAnswer::approved());
    run.child_replies(KID, "many");
    let why = run.output::<Stock>().unwrap_err();
    says(&why.message, &["the output of child kid", "expected u32"]);
}

#[test]
fn a_test_that_brings_what_nobody_asked_for_is_told_what_is() {
    let started = || TestRun::start(busy(), "lamp");
    let ship = ToolName::<(), String>::new("ship");
    let why = panics(|| started().tool_replies(ship, "x".into()));
    says(
        &why,
        &[
            "the run has not asked for tool ship",
            "tool pack, called as pack-2-1: `tool_replies` or `tool_fails`",
            "timer late: `pass` until 2026-01-01T01:00:00.000Z",
            "On::Started",
        ],
    );
    let why = panics(|| started().tool_replies(pack::TOOL.at("other"), "x".into()));
    says(&why, &["tool pack as other"]);
    let why = panics(|| started().model_replies("hi"));
    says(&why, &["has not asked for a model"]);
    let why = panics(|| started().allow());
    says(&why, &["has not asked for access"]);
    let why = panics(|| started().op_replies(ORDER, Pieces { pieces: 1 }));
    says(&why, &["has not asked for op stock:order"]);
    let why = panics(|| started().child_replies(KID, 1));
    says(&why, &["no child kid at work"]);

    let why = panics(|| started().answer(BOSS, GateAnswer::approved()));
    says(&why, &["input.answer", "no open gate boss", "tool pack"]);
    let mut waits = started();
    waits.tool_replies(pack::TOOL, "box".into());
    let content = GateAnswer::content(json!("yes"));
    let why = panics(|| waits.answer(BOSS, content));
    says(
        &why,
        &["approval gate", "gate boss: `answer`, or `pass` until"],
    );

    // An executor would record these as refused, and go on.
    let other: InputName<u32> = InputName::new("stock", "counted");
    let why = panics(|| started().send_input(other, &1));
    says(&why, &["input.stock:counted", "invalid-input"]);
    let other: InputName<u32> = InputName::new("shop", "opened");
    let why = panics(|| started().send_input(other, &1));
    says(&why, &["declares no module shop"]);

    let mut over = started();
    over.tool_fails(pack::TOOL, Failure::new("too-heavy", "an anvil"));
    let why = panics(|| over.send("hello"));
    says(
        &why,
        &["has ended, failed as too-heavy: an anvil", "On::ToolReply"],
    );
}

#[test]
fn a_story_names_everything_a_run_waits_for() {
    let waits = director(|run| {
        if matches!(run.on(), On::Started) {
            run.await_input(COUNTED);
            let _ = run.await_signal(PAID)?;
            run.start_child(KID, &doubles(), 1);
            run.call_op(ORDER, &Pieces { pieces: 1 });
            run.open_gate(Gate::answer(BOSS));
        }
        Ok(())
    });
    let run = TestRun::start(waits.child(doubles()).module(stock()), ());
    let why = panics(|| drop(run.output::<()>()));
    says(
        &why,
        &[
            "input stock:counted: `send_input`",
            "signal paid: `signal`",
            "child kid: `child_replies` or `child_fails`",
            "op stock:order: `op_replies` or `op_fails`",
            "gate boss: `answer`\n",
        ],
    );
    let agent = Agent::new("packer").tool(pack::tool());
    let mut run = TestRun::start(agent, "Pack.");
    says(
        &panics(|| drop(run.output::<()>())),
        &["a model: `model_replies`"],
    );
    run.model_replies(call_tool("pack", json!({ "item": "lamp" })));
    says(
        &panics(|| drop(run.output::<()>())),
        &["access, for tool:pack: `allow` or `deny`"],
    );
}

#[test]
fn what_would_wait_in_vain_is_no_silence() {
    let waits = || {
        director(|run| {
            run.await_input(COUNTED);
            Ok(())
        })
    };
    let why = TestRun::start(waits(), ()).output::<()>().unwrap_err();
    says(&why.message, &["input stock:counted", "add .module(..)"]);
    assert!(
        TestRun::start(waits().module(stock()), ())
            .state()
            .signals
            .awaited
            .len()
            == 1
    );

    let twice = director(|_| Ok(())).child(doubles());
    let other = DirectorFn::new("test/doubles", "2", |_| Ok(()));
    let why = panics(|| drop(TestRun::start(twice.child(other), ())));
    says(&why, &["no runtime takes the director", ".previous(..)"]);
    let why = panics(|| {
        let nameless = DirectorFn::new("No Name", "1", |_| Ok(()));
        drop(TestRun::start(nameless, ()));
    });
    says(&why, &["No Name"]);
}

#[test]
fn a_director_that_wavers_is_shown_where() {
    use std::sync::atomic::{AtomicU32, Ordering};
    let asked = AtomicU32::new(0);
    let wavers = director(move |run| {
        run.set_timer(LATE, HOUR);
        run.complete(asked.fetch_add(1, Ordering::Relaxed));
        Ok(())
    });
    let why = panics(|| drop(TestRun::start(wavers, ())));
    says(
        &why,
        &[
            "is not deterministic",
            "complete",
            "json:0",
            "json:1",
            "no random number",
        ],
    );
    assert!(!why.contains("timer.set"), "{why}");

    let asked = AtomicU32::new(0);
    let throws = director(move |_| match asked.fetch_add(1, Ordering::Relaxed) {
        0 => Ok(()),
        _ => Err("no".into()),
    });
    let why = panics(|| drop(TestRun::start(throws, ())));
    says(
        &why,
        &["is not deterministic", "decided 0 commands, then failed"],
    );
}

// --- The order of keys ---

/// How many of each.
#[tool]
fn count(of: HashMap<String, u32>) -> usize {
    of.len()
}

/// Each `HashMap` has an order of its own, and a decision must be the same
/// each time it is made.
#[test]
fn a_hash_map_is_written_alike_each_time() {
    async fn counted(
        flow: Flow,
        of: HashMap<String, u32>,
    ) -> Result<HashMap<String, u32>, Failure> {
        flow.call(count { of: of.clone() }).await?;
        Ok(of)
    }
    let given: HashMap<_, _> = (0..20).map(|n| (format!("k{n}"), n)).collect();

    let mut run = TestRun::start(Workflow::new("w", "1", counted).tool(count::tool()), &given);
    run.tool_replies(count::TOOL, 20);
    assert_eq!(run.output(), Ok(given.clone()));

    let echo = director(|run| {
        let given: HashMap<String, u32> = run.input()?;
        run.complete(given);
        Ok(())
    });
    assert_eq!(TestRun::start(echo, &given).output(), Ok(given));
}

/// A tokio is there in a plain test too, as it is in every process.
#[test]
fn a_wait_that_is_no_step_is_told_without_a_runtime() {
    async fn yields(_: Flow, (): ()) -> Result<(), Failure> {
        tokio::task::yield_now().await;
        Ok(())
    }
    let run = TestRun::start(Workflow::new("t", "1", yields), ());
    assert_eq!(run.output::<()>().unwrap_err().code(), Some("not-a-step"));
}
