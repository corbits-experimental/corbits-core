//! What programs of more than one step are written with: `#[tool]`, a
//! director that is a function, what a `Draft` says again and late, and the
//! ways a run in this process is served.

use std::sync::Arc;
use std::time::Duration;

use corbits_core::event::port::InferenceIssued;
use corbits_core::event::shapes::Turn;
use corbits_core::event::{Decision, Payload};
use corbits_core::modules::{read_run, EventName, InputName, ModuleOf, StateName};
use corbits_core::testing::{call_tool, crash, say, DiesAt, Scripted, ScriptedBy, TestRun};
use corbits_core::{
    json, tool, Agent, DirectorError, DirectorFn, DirectorName, Draft, Failure, Flow, Gate,
    GateAnswer, LocalRuntime, On, RunStatus, Shaped, SignalName, StepName, Tool, ToolUse,
    WaitingOn, Workflow,
};
use serde::{Deserialize, Serialize};

const SECOND: Duration = Duration::from_secs(1);
const HOUR: Duration = Duration::from_secs(3600);

fn director(
    decide: impl Fn(&mut Draft<'_>) -> Result<(), DirectorError> + Send + Sync + 'static,
) -> DirectorFn {
    DirectorFn::new("test/director", "1", decide)
}

// --- #[tool] ---

struct Till(&'static str);

/// Charges the card.
#[tool]
async fn charge(
    #[with] till: Arc<Till>,
    call: ToolUse,
    /// In cents.
    cents: u32,
) -> Result<String, Failure> {
    let run = &call.context.run_id;
    assert!(!run.is_empty());
    tokio::task::yield_now().await;
    Ok(format!("{} took {cents}", till.0))
}

#[tokio::test]
async fn a_tool_is_a_function_its_arguments_and_its_name() {
    async fn pay(flow: Flow, cents: u32) -> Result<String, Failure> {
        flow.call(charge { cents }).await
    }
    let tool = charge::tool(Arc::new(Till("ann")));
    let definition = json!(tool.definition());
    assert_eq!(definition["description"], "Charges the card.");
    let shape = definition["inputSchema"].to_string();
    assert!(
        shape.contains("In cents.") && !shape.contains("till"),
        "{shape}"
    );
    let runtime = LocalRuntime::builder().build().unwrap();
    let pay = Workflow::new("test/pay", "1", pay).tool(tool);
    let run = runtime.start(&pay, 40).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "ann took 40");
}

// --- A draft that says a thing again ---

const BACKOFF: Duration = Duration::from_secs(60);

#[test]
fn a_timer_and_a_gate_are_set_again_under_their_name() {
    let director = director(|run| {
        match run.on() {
            On::Started | On::Timer("renew") if run.state().timers.len() < 3 => {
                run.set_timer("renew", HOUR);
            }
            On::Timer("renew") => run.open_gate(Gate::approval("boss").expires_after(BACKOFF)),
            On::Expired(gate) => {
                run.close_gate(gate);
                if *run.now().to_string() < *"2026-01-01T03:03" {
                    run.open_gate(Gate::approval("boss").expires_after(BACKOFF));
                } else {
                    run.complete("nobody");
                }
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director, ());
    run.pass(4 * HOUR);
    assert_eq!(run.output(), Ok("nobody".to_string()), "{:?}", run.report());
}

#[test]
fn a_timer_cleared_is_the_one_that_waits() {
    let director = director(|run| {
        match run.on() {
            On::Started | On::Timer("tick") => run.set_timer("tick", HOUR),
            On::Message(_) => run.clear_timer("tick"),
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director, ());
    run.pass(2 * HOUR);
    run.send("enough");
    run.pass(9 * HOUR);
    assert!(run.is_stuck());
}

// --- A draft that is wrong says where ---

#[test]
fn what_follows_the_end_is_named() {
    let run = TestRun::start(
        director(|run| {
            run.complete(1);
            run.set_timer("later", HOUR);
            Ok(())
        }),
        (),
    );
    let why = run.output::<i32>().unwrap_err();
    assert!(why.message.contains("timer.set is drafted after"), "{why}");
}

#[test]
#[should_panic(expected = "a run that is being cancelled can call")]
fn an_undo_on_a_cancel_is_no_silence() {
    let mut run = TestRun::start(
        director(|run| {
            match run.on() {
                On::Started => run.set_timer("later", HOUR),
                On::Cancelled => run.call(fetch { page: 1 }),
                _ => {}
            }
            Ok(())
        }),
        (),
    );
    run.cancel("enough");
}

/// Fetches a page.
#[tool]
fn fetch(page: u32) -> u32 {
    page
}

/// Another.
#[tool]
fn other() {}

#[test]
#[should_panic(expected = "calls tool fetch, which it was not given: add .tool(..)")]
fn a_tool_left_out_is_found_by_a_test() {
    let all = director(|run| {
        run.call(fetch { page: 1 });
        Ok(())
    });
    TestRun::start(all.tool(other::tool()), ());
}

#[test]
fn a_tool_nobody_carries_is_found_unless_the_runtime_has_it() {
    let fetches = || {
        director(|run| {
            match run.on() {
                On::Started => run.call(fetch { page: 1 }),
                On::ToolReply(fetch::NAME, reply) => run.complete(reply.read(fetch::TOOL)?),
                _ => {}
            }
            Ok(())
        })
    };
    let started = std::panic::catch_unwind(|| TestRun::start(fetches(), ()));
    let why = started.unwrap_err();
    let why = why.downcast_ref::<String>().unwrap();
    assert!(
        why.contains("add .tool(..)") && why.contains("start_beside"),
        "{why}"
    );

    let mut run = TestRun::start_beside([fetch::NAME], fetches(), ());
    run.tool_replies(fetch::TOOL, 1);
    assert_eq!(run.output(), Ok(1));
}

#[test]
fn a_child_left_out_is_named() {
    let kid = || Agent::new("kid");
    let parent = director(move |run| {
        run.start_child("work", &kid(), "go");
        Ok(())
    });
    let why = TestRun::start(parent, ()).output::<()>().unwrap_err();
    assert!(why.message.contains("add .child(..)"), "{why}");
}

#[test]
fn in_flight_counts_what_is_drafted() {
    let director = director(|run| {
        if matches!(run.on(), On::Started) {
            for page in 0..9 {
                if run.in_flight() < 2 {
                    run.call(fetch { page });
                }
            }
        }
        Ok(())
    });
    let mut run = TestRun::start(director.tool(fetch::tool()), ());
    let asked: Vec<_> = run
        .called(fetch::TOOL)
        .iter()
        .map(|call| call.page)
        .collect();
    assert_eq!(asked, [0, 1]);
    let second = run.tool_calls()[1].id.clone();
    run.tool_replies(fetch::TOOL.at(second), 1);
    assert_eq!(run.called(fetch::TOOL)[0].page, 0);
}

/// What a run of this fails with at its start.
fn refused(
    decide: impl Fn(&mut Draft<'_>) -> Result<(), DirectorError> + Send + Sync + 'static,
) -> String {
    let run = TestRun::start(director(decide), ());
    run.output::<()>().unwrap_err().message
}

#[test]
fn what_is_drafted_twice_or_for_nobody_is_named() {
    const SEEN: StepName<u32> = StepName::new("seen");
    let why = refused(|run| {
        run.keep(SEEN, &1);
        run.keep(SEEN, &2);
        Ok(())
    });
    assert!(why.contains(r#"step "seen" is kept already"#), "{why}");
    assert!(why.contains("another StepName"), "{why}");

    let why = refused(|run| run.kept(SEEN).map(|_| ()).map_err(Into::into));
    assert!(why.contains("run.keep(..) comes first"), "{why}");

    let why = refused(|run| {
        run.stop_child("nobody");
        Ok(())
    });
    assert!(why.contains(r#"child "nobody" is stopped"#), "{why}");

    let why = refused(|run| {
        run.set_timer_at("expire-boss", run.now().clone());
        Ok(())
    });
    assert!(why.contains("begins the timer of a gate"), "{why}");

    let why = refused(|run| run.module_state(ORDERS).map(|_| ()).map_err(Into::into));
    assert!(why.contains("declares no such module"), "{why}");

    let why = refused(|run| {
        run.open_gate(Gate::approval("boss"));
        run.open_gate(Gate::approval("boss"));
        Ok(())
    });
    assert!(why.contains("boss"), "{why}");
}

#[test]
fn a_model_is_asked_twice_at_once() {
    let ask = || {
        let source = json!({ "sourceId": "p", "model": "m" });
        let ask = json!({ "source": source, "tools": [] });
        serde_json::from_value::<InferenceIssued>(ask).unwrap()
    };
    let director = director(move |run| {
        match run.on() {
            On::Started => {
                run.turn(Turn::user("Go.", run.now().clone()));
                run.infer(ask());
                run.infer(ask());
            }
            On::ModelReply(reply) if run.in_flight() == 0 => {
                run.complete(reply?.turn.text());
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director.clone(), ());
    assert_eq!(run.asked(), ["inference.complete", "inference.complete"]);
    run.model_replies("one");
    run.model_replies("two");
    assert_eq!(run.output(), Ok("two".to_string()));

    let mut run = TestRun::start(director, ());
    run.model_replies("one");
    run.model_replies(Failure::new("rate-limited", "slow down"));
    let why = run.output::<String>().unwrap_err();
    assert_eq!(why, Failure::new("rate-limited", "slow down"));
}

// --- Signals, children, modules ---

const WAITS: StepName<()> = StepName::new("waits");
const PAID: SignalName<u32> = SignalName::new("paid");

#[test]
fn a_signal_is_read_by_its_name_whenever_it_came() {
    let director = director(|run| {
        let paid = match run.on() {
            On::Message(_) => {
                run.keep(WAITS, &());
                run.await_signal(PAID)?
            }
            On::Signal("paid", paid) if run.kept(WAITS).is_ok() => Some(paid.read(PAID)?),
            _ => None,
        };
        if let Some(paid) = paid {
            run.complete(paid);
        }
        Ok(())
    });
    let mut early = TestRun::start(director.clone(), ());
    early.signal(PAID, 7);
    early.send("wait for it");
    assert_eq!(early.output(), Ok(7));

    let mut late = TestRun::start(director, ());
    late.send("wait for it");
    late.signal(PAID, 8);
    assert_eq!(late.output(), Ok(8), "{:?}", late.report());
}

#[test]
fn a_signal_acted_on_unawaited_is_given_again_to_an_await() {
    // `On::Signal` tells of it and does not take it: an await does.
    let director = director(|run| {
        match run.on() {
            On::Signal("paid", paid) => {
                let paid = paid.read(PAID)?;
                run.record(NOTED, &Placed { order: paid });
            }
            On::Message(_) => {
                if let Some(paid) = run.await_signal(PAID)? {
                    run.complete(paid);
                }
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director.module(orders()), ());
    run.signal(PAID, 7);
    assert_eq!(run.state().signals.unmatched.len(), 1);
    run.send("wait for it");
    assert!(run.state().signals.unmatched.is_empty());
    assert_eq!(run.output(), Ok(7));
}

/// Waits for an order or a payment, whichever comes in an hour.
fn waits() -> DirectorFn {
    let waits = director(|run| {
        match run.on() {
            On::Started => {
                run.await_input(PLACED);
                run.await_input(PLACED);
                let _ = run.await_signal(PAID)?;
                run.set_timer("patience", HOUR);
            }
            On::Timer("patience") => {
                run.abandon_input(PLACED);
                run.abandon_signal(PAID);
                run.abandon_signal(PAID);
                run.call(fetch { page: 1 });
            }
            On::ModuleInput(input) if input.is(PLACED) => {
                if input.read(PLACED)?.order < 10 {
                    run.await_input(PLACED);
                }
            }
            _ => {}
        }
        Ok(())
    });
    waits.module(orders()).tool(fetch::tool())
}

#[test]
fn an_input_is_awaited_once_and_let_go() {
    let waiting = |run: &TestRun| {
        let awaited = run.state().signals.awaited.iter();
        let names: Vec<_> = awaited.map(|wait| wait.signal_name.clone()).collect();
        names
    };
    let mut run = TestRun::start(waits(), ());
    assert_eq!(waiting(&run), ["input.orders:placed", "paid"]);
    run.send_input(PLACED, &Placed { order: 1 });
    assert_eq!(waiting(&run), ["paid", "input.orders:placed"]);
    run.send_input(PLACED, &Placed { order: 10 });
    assert_eq!(waiting(&run), ["paid"]);
    assert_eq!(run.state().module_state(ORDERS).unwrap().seen, [1, 10]);

    // Once it waits no more, the run is at work, and not its caller's to move.
    let mut run = TestRun::start(waits(), ());
    run.pass(HOUR);
    assert!(waiting(&run).is_empty());
    assert_eq!(run.report().waiting_on, None);
}

#[tokio::test(start_paused = true)]
async fn a_run_that_awaits_an_input_is_settled_before_its_timer() {
    let begun = tokio::time::Instant::now();
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&waits(), ()).await.unwrap();
    let report = run.settled().await.unwrap();
    assert_eq!(report.waiting_on, Some(WaitingOn::Input));
    assert!(begun.elapsed() < HOUR);
    run.cancel("enough").await.unwrap();
}

#[test]
fn a_module_a_run_was_read_without_is_told_from_one_it_never_had() {
    let mut run = TestRun::start(waits(), ());
    let orders = orders();
    let first = json!({ "seen": [] });
    assert_eq!(*run.state().module(&*orders).unwrap(), first);
    run.send_input(PLACED, &Placed { order: 10 });

    let log: Vec<_> = run.events().iter().map(|event| json!(event)).collect();
    let without = read_run(&log, &[]).unwrap().state;
    let why = without.module(&*orders).unwrap_err().to_string();
    assert_eq!(
        why,
        "module orders: the run declares it, and was read without it"
    );
    let why = without.module_state(ORDERS).unwrap_err().to_string();
    assert!(why.contains("was read without it"), "{why}");
    let with = read_run(&log, &[&*orders]).unwrap().state;
    assert_eq!(*with.module(&*orders).unwrap(), json!({ "seen": [10] }));

    // Whoever has no module of the name has its first state.
    let never = TestRun::start(director(|_| Ok(())), ());
    assert_eq!(*never.state().module(&*orders).unwrap(), first);
}

fn parent() -> DirectorFn {
    let kid = Agent::new("kid");
    let held = kid.clone();
    director(move |run| {
        match run.on() {
            On::Started => run.start_child("the-kid", &kid, "go"),
            On::Message(_) => run.stop_child("the-kid"),
            On::ChildReply("the-kid", reply) => run.complete(reply.read::<String>()?),
            _ => {}
        }
        Ok(())
    })
    .child(held)
}

#[tokio::test]
async fn a_child_answers_under_its_name_however_long_the_run_id() {
    for run_id in ["r".to_string(), "r".repeat(126)] {
        let model = Scripted::new([say("done")]);
        let runtime = LocalRuntime::builder().inference(model).build().unwrap();
        let run = runtime.start(&parent(), ()).run_id(run_id).await.unwrap();
        let output = tokio::time::timeout(5 * SECOND, run.output::<String>());
        assert_eq!(output.await.expect("it ends").unwrap(), "done");
        let spawned =
            run.events()
                .await
                .unwrap()
                .into_iter()
                .find_map(|event| match &event.payload {
                    Payload::Decision(Decision::ChildSpawned(child)) => Some(child.clone()),
                    _ => None,
                });
        assert!(spawned.unwrap().director_hash.is_some());
    }
}

#[test]
fn a_child_that_is_stopped_ends_its_parent_as_cancelled() {
    let mut run = TestRun::start(parent(), ());
    run.send("stop it");
    assert!(run
        .state()
        .children
        .values()
        .all(|kid| kid.cancel_requested));
    run.child_cancelled("the-kid");
    let why = run.output::<String>().unwrap_err();
    assert_eq!(why.code(), Some("child-cancelled"));
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize, Shaped)]
struct Orders {
    seen: Vec<u32>,
}

#[derive(Clone, Serialize, Deserialize, Shaped)]
struct Placed {
    order: u32,
}

const ORDERS: StateName<Orders> = StateName::new("orders");
const PLACED: InputName<Placed> = InputName::new("orders", "placed");
const NOTED: EventName<Placed> = EventName::new("orders", "noted");

fn orders() -> Arc<dyn corbits_core::modules::Module> {
    let module = ModuleOf::new(ORDERS, 1);
    let module = module.input(PLACED, |orders, placed| orders.seen.push(placed.order));
    let module = module.event(NOTED, |_, _| {});
    module.build().unwrap()
}

#[test]
fn a_modules_first_state_is_its_default() {
    let director = director(|run| {
        run.complete(run.module_state(ORDERS)?);
        Ok(())
    });
    let run = TestRun::start(director.module(orders()), ());
    assert_eq!(run.output(), Ok(Orders::default()));
}

async fn takes(flow: Flow, (): ()) -> Result<(u32, u32), Failure> {
    let first = flow.receive(PLACED).await?;
    let second = loop {
        let placed = flow.receive(PLACED).await?;
        if placed.order > 10 {
            break placed;
        }
    };
    Ok((first.order, second.order))
}

async fn slow(flow: Flow, (): ()) -> Result<(u32, u32), Failure> {
    flow.sleep(HOUR).await;
    takes(flow, ()).await
}

#[test]
fn a_workflow_receives_a_modules_inputs_early_and_late() {
    let mut run = TestRun::start(Workflow::new("t", "1", takes).module(orders()), ());
    run.send_input(PLACED, &Placed { order: 1 });
    run.send_input(PLACED, &Placed { order: 2 });
    run.send_input(PLACED, &Placed { order: 30 });
    assert_eq!(run.output(), Ok((1, 30)));
    assert!(run.state().signals.awaited.is_empty());

    let mut run = TestRun::start(Workflow::new("t", "1", slow).module(orders()), ());
    for order in [1, 2, 30] {
        run.send_input(PLACED, &Placed { order });
    }
    run.pass(HOUR);
    assert_eq!(run.output(), Ok((1, 30)));
}

#[test]
fn an_input_waited_for_in_vain_is_let_go() {
    async fn briefly(flow: Flow, (): ()) -> Result<bool, Failure> {
        let placed = flow.within(HOUR, flow.receive(PLACED)).await;
        Ok(placed.is_ok())
    }
    let mut run = TestRun::start(Workflow::new("t", "1", briefly).module(orders()), ());
    assert_eq!(run.state().signals.awaited.len(), 1);
    run.pass(HOUR);
    assert_eq!(run.output(), Ok(false));
    assert!(run.state().signals.awaited.is_empty());
}

#[tokio::test]
async fn a_webhook_delivered_twice_is_taken_once_and_the_state_is_read() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let takes = Workflow::new("t", "1", takes).module(orders());
    let run = runtime.start(&takes, ()).await.unwrap();
    run.settled().await.unwrap();
    for (id, order) in [("a", 1), ("a", 1), ("b", 30)] {
        let placed = Placed { order };
        run.send_input_as(id, PLACED, &placed).await.unwrap();
    }
    assert_eq!(run.output::<(u32, u32)>().await.unwrap(), (1, 30));
    let state = run.state().await.unwrap();
    assert_eq!(state.module_state(ORDERS).unwrap().seen, [1, 30]);
}

// --- Whose tools a run is served by ---

#[derive(Deserialize, Shaped)]
struct Nothing {}

#[tokio::test]
async fn a_run_is_served_by_the_tools_of_the_value_it_was_started_of() {
    let desk = |who: &'static str| {
        let account = move |_: Nothing| async move { Ok::<_, String>(format!("account of {who}")) };
        Agent::new("desk").tool(Tool::new("account", "The account.", account))
    };
    // Asks for the account, and says what it was told.
    let model = ScriptedBy::new(|_, said| match said {
        "mine?" => call_tool("account", json!({})),
        _ => say("done"),
    });
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let ann = runtime.start(&desk("ann"), "mine?").await.unwrap();
    let bob = runtime.start(&desk("bob"), "mine?").await.unwrap();
    for (run, who) in [(ann, "ann"), (bob, "bob")] {
        run.settled().await.unwrap();
        let said = json!(run.state().await.unwrap().conversation).to_string();
        assert!(said.contains(&format!("account of {who}")), "{who}: {said}");
    }
}

#[tokio::test]
async fn a_run_of_an_earlier_version_is_served_by_its_own_tools() {
    let of = |version: &str| {
        let said = version.to_string();
        let tool = Tool::new("which", "", move |_: Nothing| {
            let said = said.clone();
            async move { Ok::<_, String>(said) }
        });
        DirectorFn::new("which", version, |run| {
            match run.on() {
                On::Message(_) => {
                    run.call_tool(
                        corbits_core::ToolName::<_, String>::new("which"),
                        &json!({}),
                    );
                }
                On::ToolReply(_, reply) => {
                    let which = corbits_core::ToolName::<serde_json::Value, String>::new("which");
                    run.complete(reply.read(which)?);
                }
                _ => {}
            }
            Ok(())
        })
        .tool(tool)
    };
    let stores = corbits_core::Stores::in_memory();
    let first = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    first
        .start(&of("1"), ())
        .run_id("old")
        .await
        .unwrap()
        .settled()
        .await
        .unwrap();
    drop(first);
    let builder = LocalRuntime::builder().stores(stores);
    let next = builder.director(of("2")).previous(of("1")).build().unwrap();
    let old = loop {
        let old = next.open("old").await.unwrap();
        if old.send("which are you?").await.is_ok() {
            break old;
        }
    };
    assert_eq!(old.output::<String>().await.unwrap(), "1");
}

// --- The saga, killed at every append ---

/// Refuses.
#[tool]
fn refuse() -> Result<(), Failure> {
    Err(Failure::new("refused", "no"))
}

#[tokio::test(start_paused = true)]
async fn an_approval_survives_a_crash_at_every_append() {
    async fn asks(flow: Flow, page: u32) -> Result<u32, Failure> {
        let got = flow.call(fetch { page }).idempotent().await?;
        let sure = Gate::approval("sure").expires_after(HOUR);
        if flow.ask(sure).await?.is_approved() {
            return Ok(got);
        }
        flow.call(refuse {}).await.map(|()| 0)
    }
    let asks = Workflow::new("test/asks", "1", asks);
    let asks = asks.tools([fetch::tool(), refuse::tool()]);
    let mut places = 0;
    for nth in 1..99 {
        let mut over = true;
        for at in [DiesAt::Before(nth), DiesAt::After(nth)] {
            let person = |run: corbits_core::Run| async move {
                run.settled().await.unwrap();
                let _ = run.answer("sure", GateAnswer::approved()).await;
                run.ended().await.unwrap();
            };
            let ended = crash(at, LocalRuntime::builder, &asks, 7, person).await;
            if let Some((report, _)) = ended {
                over = false;
                places += 1;
                assert_eq!(report.status, RunStatus::Completed, "{at:?}: {report:?}");
                assert_eq!(report.output, Some(json!(7)));
            }
        }
        if over {
            break;
        }
    }
    assert!(places >= 8, "{places}");
}

/// A run that needs nobody is seen to its end all the same.
#[tokio::test(start_paused = true)]
async fn a_person_with_nothing_to_do_does_nothing() {
    async fn naps(flow: Flow, page: u32) -> Result<u32, Failure> {
        flow.sleep(HOUR * 24).await;
        flow.call(fetch { page }).idempotent().await
    }
    let naps = Workflow::new("test/naps", "1", naps).tool(fetch::tool());
    let mut nth = 1;
    while let Some((report, _)) = crash(
        DiesAt::After(nth),
        LocalRuntime::builder,
        &naps,
        7,
        |_| async {},
    )
    .await
    {
        assert_eq!(report.output, Some(json!(7)), "{nth}");
        nth += 1;
    }
    assert!(nth > 4, "{nth}");
}

#[tokio::test(start_paused = true)]
#[should_panic(expected = "waits for an answer at gate sure, and the person did not answer")]
async fn a_person_who_forgets_is_told_so() {
    async fn asks(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.ask(Gate::approval("sure")).await.map(drop)
    }
    let asks = Workflow::new("test/asks", "1", asks);
    let forgets = |_| async {};
    crash(DiesAt::After(2), LocalRuntime::builder, &asks, (), forgets).await;
}

/// Who answers late is waited for, and who waits for the run itself is not.
#[tokio::test(start_paused = true)]
#[should_panic(expected = "waits for a message, and the person did not answer")]
async fn a_person_who_waits_too_is_told_so() {
    async fn hears(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.message().await
    }
    let hears = Workflow::new("test/hears", "1", hears);
    let late = |run: corbits_core::Run| async move {
        tokio::time::sleep(HOUR * 3).await;
        let _ = run.send("hello").await;
    };
    let at = DiesAt::After(2);
    let (report, _) = crash(at, LocalRuntime::builder, &hears, (), late)
        .await
        .unwrap();
    assert_eq!(report.output, Some(json!("hello")));
    let waits = |run: corbits_core::Run| async move { drop(run.ended().await) };
    crash(at, LocalRuntime::builder, &hears, (), waits).await;
}

// --- A model that is asked for a shape ---

const HELPER: DirectorName<String> = DirectorName::new("helper");

#[test]
fn a_prompt_says_the_shape_it_is_read_as() {
    async fn plan(flow: Flow, topic: String) -> Result<Orders, Failure> {
        let _ = HELPER;
        flow.prompt("Plan.", topic).read().await
    }
    let mut run = TestRun::start(Workflow::new("t", "1", plan), "x");
    let asked = json!(run.state().in_flight).to_string();
    assert!(
        asked.contains("Reply with JSON alone") && asked.contains("seen"),
        "{asked}"
    );
    run.model_replies("```json\n{ \"seen\": [3] }\n```");
    assert_eq!(run.output(), Ok(Orders { seen: vec![3] }));
}
