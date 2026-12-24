//! What once broke a workflow: values, panics and orders it did not foresee.

use std::cell::{Cell, RefCell};
use std::future::{poll_fn, Future};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use corbits_core::event::classed::InputEvent;
use corbits_core::event::{parse_event, Event, Payload};
use corbits_core::modules::{reduce_with, Module, ModuleOf, OpName, StateName};
use corbits_core::ports::stores::Stores;
use corbits_core::testing::{tokio_clock, TestRun};
use corbits_core::workflow::{at_most, race, Given, Phase, Reading, Why, DENIED};
use corbits_core::{
    json, tool, Cause, Command, Director, DirectorName, Failure, Flow, Gate, GateAnswer,
    LocalRuntime, RunState, RunStatus, Shape, Tool, ToolName, ToolUse, Workflow,
};
use serde_json::Value;

type Do = ToolName<Value, Value>;

const A: Do = ToolName::new("a");
const UN_A: Do = ToolName::new("un_a");
const SEC: Duration = Duration::from_secs(1);

/// A tool that takes any object, and does nothing.
fn idle(name: Do) -> Tool {
    Tool::with_shape(name.as_str(), "", Shape::object(), |_: ToolUse| async {
        Ok::<_, Failure>(json!({}))
    })
}

fn why<T: serde::de::DeserializeOwned + std::fmt::Debug>(run: &TestRun) -> Failure {
    run.output::<T>().unwrap_err()
}

/// `levels` lists, one within the other.
fn deep(levels: usize) -> Value {
    (0..levels).fold(json!(1), |inner, _| json!([inner]))
}

// --- An undo that is given what is no object ---

/// Counts what is in stock.
#[tool]
async fn count(many: u64) -> Result<u64, Failure> {
    Ok(many)
}

/// Lists what is in stock.
#[tool]
async fn list(many: u64) -> Result<Vec<u64>, Failure> {
    Ok(vec![many])
}

/// Names what is in stock.
#[tool]
async fn name(many: u64) -> Result<String, Failure> {
    Ok(many.to_string())
}

/// Puts back what was counted, listed and named.
#[tool]
async fn put_back(
    count: Given<u64>,
    list: Given<Vec<u64>>,
    name: Given<String>,
) -> Result<(), Failure> {
    let told = json!({ "count": count, "list": list, "name": name });
    Err(Failure::new("told", told.to_string()))
}

#[tokio::test(start_paused = true)]
async fn an_undo_is_given_a_number_a_list_or_a_text_as_its_step_gave_it() {
    async fn stock(flow: Flow, which: String) -> Result<(), Failure> {
        let undo = || put_back {
            count: Given::default(),
            list: Given::default(),
            name: Given::default(),
        };
        match which.as_str() {
            "count" => flow
                .call(count { many: 7 })
                .undo(|count| put_back { count, ..undo() })
                .await
                .map(drop)?,
            "list" => flow
                .call(list { many: 7 })
                .undo(|list| put_back { list, ..undo() })
                .await
                .map(drop)?,
            _ => flow
                .call(name { many: 7 })
                .undo(|name| put_back { name, ..undo() })
                .await
                .map(drop)?,
        }
        Err(Failure::new("over", "sold out"))
    }
    let tools = [count::tool(), list::tool(), name::tool(), put_back::tool()];
    let stock = Workflow::new("stock", "1", stock).tools(tools);
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let runtime = LocalRuntime::builder().clock(clock).build().unwrap();
    for (which, told) in [
        ("count", json!({ "count": 7, "list": null, "name": null })),
        ("list", json!({ "count": null, "list": [7], "name": null })),
        ("name", json!({ "count": null, "list": null, "name": "7" })),
    ] {
        let run = runtime.start(&stock, which.to_string()).await.unwrap();
        run.ended().await.unwrap();
        let events = serde_json::to_string(&run.events().await.unwrap()).unwrap();
        let told = json!(told.to_string()).to_string();
        let told = told.trim_matches('"');
        assert!(events.contains(told), "{which}: no {told} in {events}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_text_that_mends_nothing_is_refused_as_it_was_sent() {
    let put_back_by_name = |arguments: Value| {
        Workflow::new("t", "1", move |flow: Flow, (): ()| {
            let arguments = arguments.clone();
            async move {
                let put_back: Do = ToolName::new("put_back");
                flow.call_tool(put_back, &arguments).await
            }
        })
        .tools([put_back::tool()])
    };
    let runtime = LocalRuntime::builder().build().unwrap();
    for (sent, code) in [
        (json!({ "count": "seven" }), None),
        (json!({ "count": "\"7\"" }), None),
        (json!({ "count": "7", "list": 7 }), None),
        (json!({ "count": "7" }), Some("told")),
    ] {
        let run = runtime.start(&put_back_by_name(sent.clone()), ());
        let error = run.await.unwrap().ended().await.unwrap().error.unwrap();
        let is_told = error.code() == Some("told");
        assert_eq!(is_told, code.is_some(), "{sent}: {error}");
    }
}

// --- Values nested deeper than an event holds ---

const PAY: OpName<Value, Value> = OpName::new("bank", "pay");
const KID: DirectorName<Value, Value> = DirectorName::new("kid");

/// Does something with an undo, and then what no event has room for.
async fn too_deep(flow: Flow, how: String) -> Result<(), Failure> {
    let nothing = json!({});
    let undo = flow.call_tool(UN_A, &nothing);
    flow.call_tool(A, &nothing).undo(|_| undo).await?;
    let given = |got| flow.call_tool(UN_A, &json!({ "got": got }));
    match how.as_str() {
        "call" => flow
            .call_tool(A, &json!({ "deep": deep(63) }))
            .await
            .map(drop),
        "op" => flow.call_op(PAY, &deep(63)).await.map(drop),
        "gate" => {
            let gate = Gate::approval("ok").request(deep(63));
            flow.ask(gate).await.map(drop)
        }
        "undo" => {
            flow.child(KID, &nothing).undo(given).await?;
            Err(Failure::new("over", "sold out"))
        }
        _ => {
            race(flow.child(KID, &nothing).undo(given), flow.sleep(SEC)).await;
            Err(Failure::new("over", "sold out"))
        }
    }
}

fn too_deeps() -> Workflow {
    let bank = ModuleOf::new(StateName::<Value>::new("bank"), 1)
        .op(PAY, |_, _| {})
        .build()
        .unwrap();
    let kid = Workflow::new("kid", "1", |_: Flow, given: Value| async move { Ok(given) });
    let tools = [idle(A), idle(UN_A)];
    Workflow::new("t", "1", too_deep)
        .module(bank)
        .child(kid)
        .tools(tools)
}

#[test]
fn a_value_too_deep_for_the_log_fails_its_step_and_the_rest_is_undone() {
    for how in ["call", "op", "gate"] {
        let mut run = TestRun::start(too_deeps(), how.to_string());
        run.tool_replies(A, json!({}));
        run.tool_replies(UN_A, json!({}));
        let why = why::<()>(&run);
        assert_eq!(why.code(), Some("threw"), "{how}: {why}");
        assert!(why.message.contains("at most 32 deep"), "{how}: {why}");
        let left = Reading::of(run.events()).unwrap().owed;
        assert!(left.is_empty(), "{how}: {left:?}");
    }
}

#[test]
fn an_undo_that_has_no_room_for_what_its_step_gave_is_made_without() {
    let mut run = TestRun::start(too_deeps(), "undo".to_string());
    run.tool_replies(A, json!({}));
    run.child_replies("kid", deep(63));
    assert!(run.tool_calls()[0].arguments.is_empty());
    run.tool_replies(UN_A, json!({}));
    run.tool_replies(UN_A, json!({}));
    assert_eq!(why::<()>(&run).code(), Some("over"));
    assert!(Reading::of(run.events()).unwrap().owed.is_empty());
}

#[test]
fn an_undo_is_told_nothing_of_a_late_output_too_deep_for_the_log() {
    let mut run = TestRun::start(too_deeps(), "late".to_string());
    run.tool_replies(A, json!({}));
    run.pass(SEC);
    run.child_replies("kid", deep(63));
    let calls = run.tool_calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert!(calls[0].arguments.is_empty(), "{calls:?}");
    run.tool_replies(UN_A, json!({}));
    run.tool_replies(UN_A, json!({}));
    assert_eq!(why::<()>(&run).code(), Some("over"));
}

// --- A function that panics before there is a future ---

#[tokio::test(start_paused = true)]
async fn a_function_that_panics_before_its_first_await_fails_as_one_after_it_does() {
    static IS_BAD: AtomicBool = AtomicBool::new(false);
    let order = |flow: Flow, (): ()| {
        assert!(!IS_BAD.load(Ordering::SeqCst), "a bad deploy");
        async move {
            let undo = flow.call_tool(UN_A, &json!({}));
            flow.call_tool(A, &json!({})).undo(|_| undo).await?;
            flow.message().await
        }
    };
    let order = Workflow::new("t", "1", order).tools([idle(A), idle(UN_A)]);
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    let runtime = || {
        let runtime = LocalRuntime::builder().clock(clock.clone());
        runtime.stores(stores.clone()).director(order.clone())
    };
    let first = runtime().build().unwrap();
    let run = first.start(&order, ()).run_id("r").await.unwrap();
    run.settled().await.unwrap();
    first.shutdown().await;
    drop((run, first));
    IS_BAD.store(true, Ordering::SeqCst);
    // It no longer fits its log, so the run is parked, and lost nothing.
    let next = runtime().build().unwrap();
    let run = next.open("r").await.unwrap();
    run.send("on with it").await.unwrap();
    assert_eq!(run.settled().await.unwrap().status, RunStatus::Running);
    let reading = Reading::of(&run.events().await.unwrap()).unwrap();
    assert_eq!(reading.phase, Phase::Parked);

    let never = |_: Flow, (): ()| {
        assert!(IS_BAD.load(Ordering::SeqCst) && 1 > 2, "at once");
        async move { Ok::<(), Failure>(()) }
    };
    let run = TestRun::start(Workflow::new("t", "1", never), ());
    let why = why::<()>(&run);
    assert_eq!(why.code(), Some("threw"));
    assert_eq!(why.message, "the workflow panicked: at once");
}

// --- What is asked again ---

#[test]
fn a_reply_that_does_not_fit_is_not_asked_again_when_only_other_failures_are() {
    let ask = |codes: &'static [&'static str]| {
        Workflow::new("t", "1", move |flow: Flow, (): ()| async move {
            let ask = flow.prompt("claude", "How many?").retry(3, SEC);
            ask.only(codes.iter().copied()).read::<u32>().await
        })
    };
    let mut run = TestRun::start(ask(&["overloaded"]), ());
    run.model_replies("many");
    assert_eq!(why::<u32>(&run).code(), Some("unexpected-output"));

    let mut run = TestRun::start(ask(&["overloaded", "unexpected-output"]), ());
    run.model_replies("many");
    run.model_replies("3");
    assert_eq!(run.output::<u32>().unwrap(), 3);
}

// --- Many at once ---

#[test]
fn those_that_wait_are_looked_at_once_when_one_ends() {
    let polls = Cell::new(0);
    let is_told = Cell::new(false);
    let wakers = RefCell::new(Vec::new());
    let (polls, is_told, wakers) = (&polls, &is_told, &wakers);
    let waits = |until_told: bool| {
        poll_fn(move |cx| {
            polls.set(polls.get() + 1);
            if until_told && !is_told.get() {
                wakers.borrow_mut().push(cx.waker().clone());
                return Poll::Pending;
            }
            Poll::Ready(())
        })
    };
    let mut all = Box::pin(at_most(3, [true, true, false, false].map(waits)));
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    assert!(all.as_mut().poll(&mut cx).is_pending());
    assert_eq!(polls.get(), 4, "each once");
    assert!(all.as_mut().poll(&mut cx).is_pending());
    assert_eq!(polls.get(), 4, "nothing is new to any");
    is_told.set(true);
    wakers.take().into_iter().for_each(Waker::wake);
    assert!(all.as_mut().poll(&mut cx).is_ready());
    assert_eq!(polls.get(), 6);
}

// --- A child let go ---

#[tokio::test(start_paused = true)]
async fn a_child_let_go_undoes_what_it_did_before_its_own_undo_is_made() {
    let done = Arc::new(Mutex::new(Vec::new()));
    let tool = |name: Do| {
        let done = done.clone();
        Tool::with_shape(name.as_str(), "", Shape::object(), move |given: ToolUse| {
            done.lock()
                .unwrap()
                .push(given.call.arguments["name"].clone());
            async move { Ok::<_, Failure>(json!({})) }
        })
    };
    let kid = |flow: Flow, _: Value| async move {
        let undo = flow.call_tool(UN_A, &json!({ "name": "the kid's undo" }));
        let made = flow.call_tool(A, &json!({ "name": "the kid" }));
        made.undo(|_| undo).await?;
        flow.message().await.map(|said| json!(said))
    };
    let kid = Workflow::new("kid", "1", kid).tools([tool(A), tool(UN_A)]);
    let parent = |flow: Flow, (): ()| async move {
        let undo = flow.call_tool(UN_A, &json!({ "name": "its parent's" }));
        let kid = flow.child(KID, &json!({})).undo(|_| undo);
        race(kid, flow.sleep(60 * SEC)).await;
        Err::<(), _>(Failure::new("over", "sold out"))
    };
    let parent = Workflow::new("t", "1", parent)
        .child(kid.clone())
        .tools([tool(UN_A)]);
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let runtime = LocalRuntime::builder()
        .stores(Stores::in_memory_at(&clock))
        .clock(clock)
        .director(kid)
        .build()
        .unwrap();
    let run = runtime.start(&parent, ()).await.unwrap();
    let error = run.ended().await.unwrap().error.unwrap();
    assert_eq!(error.code(), Some("over"));
    let done = done.lock().unwrap().clone();
    assert_eq!(
        done,
        [
            json!("the kid"),
            json!("the kid's undo"),
            json!("its parent's")
        ]
    );
}

// --- A log that no engine wrote ---

#[test]
fn a_malformed_log_is_told_of_and_ends_no_process() {
    async fn undoes(flow: Flow, (): ()) -> Result<(), Failure> {
        let undo = |got| flow.call_tool(UN_A, &json!({ "got": got }));
        flow.call_tool(A, &json!({})).undo(undo).await.map(drop)
    }
    let director = Workflow::new("t", "1", undoes);
    let run = TestRun::start_beside(["a", "un_a"], director.clone(), ());
    let log: Vec<Value> = run.events().iter().map(|event| json!(event)).collect();
    let begun = log.iter().position(|event| event["kind"] == "step.started");
    let begun = begun.unwrap();
    let odd = [
        json!(null),
        json!(0),
        json!(1.5),
        json!(1e300),
        json!(""),
        json!("a".repeat(5000)),
        json!([]),
        json!({}),
        json!({ "step": 1 }),
        json!({ "step": "a".repeat(128) }),
        deep(60),
    ];
    let keys = [
        "n",
        "call",
        "op",
        "child",
        "sleep",
        "until",
        "gate",
        "signal",
        "message",
        "now",
        "prompt",
        "undo",
        "stop",
        "retry",
        "timeoutMs",
        "idempotent",
    ];
    let whole = odd.iter().map(|odd| (None, odd));
    let within = keys
        .iter()
        .flat_map(|key| odd.iter().map(move |odd| (Some(*key), odd)));
    for id in [
        "a",
        "undo-",
        "undo-undo-a",
        "durable-stop",
        &"a".repeat(128),
    ] {
        for (key, odd) in whole.clone().chain(within.clone()) {
            let mut log = log.clone();
            let mut record = json!({ "n": 1, "call": { "tool": "a", "with": {} } });
            match key {
                Some(key) => record[key] = odd.clone(),
                None => record = odd.clone(),
            }
            log[begun]["data"]["stepId"] = json!(id);
            log[begun]["data"]["input"] = json!({ "ref": format!("json:{record}") });
            let log = log.into_iter().map(|event| parse_event(event).unwrap());
            let log: Vec<Event> = log.collect();
            let reading = Reading::of(&log).unwrap();
            assert!(
                reading.waiting.len() + reading.unread.len() <= 1,
                "{record}"
            );
            let modules: Vec<&dyn Module> = director.modules().iter().map(AsRef::as_ref).collect();
            let mut state = RunState::default();
            for event in &log {
                reduce_with(&mut state, &modules, event).unwrap();
            }
            let at = log[0].at.clone();
            director.decide(&state, &Cause::Started { at }).unwrap();
        }
    }
}

/// What the workflow writes at the last event of `log`, by the kinds of the
/// events and how the run ended.
fn written(director: &Workflow, log: &[Value]) -> Vec<String> {
    let modules: Vec<&dyn Module> = director.modules().iter().map(AsRef::as_ref).collect();
    let mut state = RunState::default();
    let log = log.iter().map(|event| parse_event(event.clone()).unwrap());
    let log: Vec<Event> = log.collect();
    for event in &log {
        reduce_with(&mut state, &modules, event).unwrap();
    }
    let event = Box::new(InputEvent::new(log.last().unwrap().clone()).unwrap());
    let commands = director.decide(&state, &Cause::Input { event }).unwrap();
    let said = commands.iter().map(|command| match command {
        Command::Append(decision) => Payload::Decision(decision.clone()).kind().into_owned(),
        Command::ModuleEvent { name, .. } => format!("durable:{name}"),
        Command::Fail { error } => format!("fails {}", error.code().unwrap_or("")),
        Command::Issue { .. } => "calls".into(),
        other => format!("{other:?}"),
    });
    said.collect()
}

/// `log` with an event of the workflow's own module before its last one.
fn spoiled(mut log: Vec<Value>, kind: &str, data: &Value) -> Vec<Value> {
    let mut event = log[1].clone();
    event["kind"] = json!(kind);
    event["data"] = json!({ "data": data });
    log.insert(log.len() - 1, event);
    log
}

/// A run that did `a`, whose undo is `un_a`, and waits for a message.
fn did_a() -> (Workflow, TestRun) {
    async fn did(flow: Flow, (): ()) -> Result<String, Failure> {
        let undo = flow.call_tool(UN_A, &json!({}));
        flow.call_tool(A, &json!({})).undo(|_| undo).await?;
        flow.message().await
    }
    let did = Workflow::new("t", "1", did);
    let mut run = TestRun::start_beside(["a", "un_a"], did.clone(), ());
    run.tool_replies(A, json!({}));
    (did, run)
}

fn until(run: &TestRun, kind: &str) -> Vec<Value> {
    let log: Vec<Value> = run.events().iter().map(|event| json!(event)).collect();
    let last = log.iter().rposition(|event| event["kind"] == kind).unwrap();
    log[..=last].to_vec()
}

#[test]
fn a_stop_undoes_what_was_done_though_an_event_beside_the_steps_cannot_be_read() {
    let (did, mut run) = did_a();
    run.stop("enough");
    let stopped = until(&run, "input.durable:stop");
    let whole = written(&did, &stopped);
    assert!(whole.contains(&"calls".to_string()), "{whole:?}");
    for doubt in [json!({}), json!({ "step": 1 }), json!(null)] {
        let spoiled = spoiled(stopped.clone(), "durable:doubted", &doubt);
        assert_eq!(written(&did, &spoiled), whole, "{doubt}");
    }
}

#[test]
fn a_run_whose_end_cannot_be_read_is_undone_and_fails() {
    let (did, mut run) = did_a();
    run.send("done");
    let sent = until(&run, "input.message");
    for end in [
        json!({}),
        json!({ "error": 1 }),
        json!({ "error": { "code": "x" } }),
    ] {
        let spoiled = spoiled(sent.clone(), "durable:ended", &end);
        let written = written(&did, &spoiled);
        assert_eq!(
            written.last().map(String::as_str),
            Some("calls"),
            "{end}: {written:?}"
        );
    }
}

#[test]
fn a_run_whose_end_cannot_be_read_says_so() {
    let waits = |flow: Flow, (): ()| async move { flow.message().await };
    let waits = Workflow::new("t", "1", waits);
    let mut run = TestRun::start(waits.clone(), ());
    run.send("done");
    let sent = until(&run, "input.message");
    let spoiled = spoiled(sent, "durable:ended", &json!({ "error": 1 }));
    let written = written(&waits, &spoiled);
    assert_eq!(written.last().unwrap(), "fails unread", "{written:?}");
}

#[test]
fn a_cancel_ends_a_run_of_which_an_event_cannot_be_read() {
    let (did, mut run) = did_a();
    run.cancel("enough");
    let cancelled = until(&run, "input.cancel");
    let whole = written(&did, &cancelled);
    for (kind, data) in [
        ("doubted", json!({})),
        ("parked", json!({})),
        ("ended", json!({})),
    ] {
        let spoiled = spoiled(cancelled.clone(), &format!("durable:{kind}"), &data);
        assert_eq!(written(&did, &spoiled), whole, "{kind}");
    }
}

#[test]
fn a_park_is_read_where_only_what_the_engine_goes_by_is_odd() {
    let (_, mut run) = did_a();
    run.send("done");
    let log = until(&run, "input.message");
    let log = &log[..log.len() - 1];
    let mut gate = log[1].clone();
    gate["kind"] = json!("gate.opened");
    let under = json!({ "directorHash": "h", "wentOnHash": "h" });
    gate["data"] = json!({ "gateId": "durable-changed-1", "type": "approval", "parked": under });
    // One of which not even the problem can be read is a park all the same,
    // and a reason only another SDK has is told as that SDK gave it.
    let of_another = json!({ "problem": { "why": "moon" }, "seen": 1, "directorHash": "h" });
    for (parked, why) in [
        (json!({}), None),
        (of_another, Some(Why::Other("moon".into()))),
    ] {
        let mut log = log.to_vec();
        log.push(gate.clone());
        let log = spoiled(log, "durable:parked", &parked);
        let log = log.into_iter().map(|event| parse_event(event).unwrap());
        let reading = Reading::of(&log.collect::<Vec<_>>());
        match why {
            None => assert_eq!(reading.unwrap_err().code(), Some("unread")),
            why => assert_eq!(reading.unwrap().problem.map(|problem| problem.why), why),
        }
    }
    for (key, odd) in [
        ("seen", json!("x")),
        ("seen", json!(-1)),
        ("directorHash", json!(7)),
        ("directorHash", json!(null)),
        ("was", json!([])),
    ] {
        let mut parked = json!({ "problem": { "why": "ends" }, "seen": 1, "directorHash": "h" });
        parked[key] = odd;
        let mut log = log.to_vec();
        log.push(gate.clone());
        let log = spoiled(log, "durable:parked", &parked);
        let log = log.into_iter().map(|event| parse_event(event).unwrap());
        let reading = Reading::of(&log.collect::<Vec<_>>()).unwrap();
        assert_eq!(reading.phase, Phase::Parked, "{parked}");
        assert_eq!(reading.problem.unwrap().why, Why::Ends, "{parked}");
    }
}

// --- What a version is ---

#[test]
fn a_hash_is_of_what_the_author_calls_it_and_not_of_what_it_carries() {
    async fn one(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.message().await.map(drop)
    }
    let of = |version: &str| Workflow::new("t", version, one);
    let tool = |words: &str| {
        Tool::with_shape("send", words, Shape::object(), |_: ToolUse| async {
            Ok::<_, Failure>(())
        })
    };
    let first = of("1").tool(tool("Sends."));
    for same in [
        of("1"),
        of("1").tool(tool("Sends it.")),
        first.clone().child(of("7")),
        first.clone().source("other"),
    ] {
        assert_eq!(same.hash(), first.hash());
    }
    let tally = |version| {
        let module = ModuleOf::new(StateName::<Value>::new("tally"), version);
        of("1").module(module.build().unwrap())
    };
    let others = [of("2"), tally(1), tally(2)];
    for (n, other) in others.iter().enumerate() {
        assert_ne!(other.hash(), first.hash());
        assert!(others[..n].iter().all(|one| one.hash() != other.hash()));
    }
}

// --- What a person says ---

#[test]
fn an_answer_is_read_as_a_type_and_a_denial_is_a_failure() {
    let answer = |said: Value| -> GateAnswer { serde_json::from_value(said).unwrap() };
    let seven = [json!({ "content": "7" }), json!({ "content": "```7```" })];
    for said in seven {
        assert_eq!(answer(said).read::<u32>(), Ok(7));
    }
    let said = answer(json!({ "content": { "n": 7 } }));
    assert_eq!(said.read::<Value>(), Ok(json!({ "n": 7 })));
    assert_eq!(GateAnswer::approved().read::<()>(), Ok(()));

    let why = GateAnswer::content("eh").read::<u32>().unwrap_err();
    assert_eq!(why.code(), Some("unexpected-output"));
    assert!(why.message.starts_with("the answer: "), "{why}");
    let no = GateAnswer::denied("too dear").read::<u32>().unwrap_err();
    assert_eq!((no.code(), &*no.message), (Some(DENIED), "too dear"));
    let no = answer(json!({ "decision": "denied" })).read::<()>();
    assert_eq!(no.unwrap_err().message, "a person said no");
}
