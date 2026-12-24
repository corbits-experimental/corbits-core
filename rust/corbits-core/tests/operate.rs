//! What whoever runs the runs does with them: find, follow, answer and mend
//! them, from a process that holds none of their code.

use std::collections::HashSet;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::document::Registry;
use corbits_core::event::{Event, IsoTime};
use corbits_core::testing::{say, tokio_clock, Scripted};
use corbits_core::time::{instant_ms, iso_ms, system_clock, Clock};
use corbits_core::workflow::{Misfit, Phase};
use corbits_core::{
    json, tool, Agent, BuildError, Director, DirectorName, Failure, Flow, Gate, GateAnswer,
    LocalRuntime, Removal, Run, RunStatus, Runs, RuntimeError, Shaped, Standing, Stores, WaitsFor,
    Workflow, WorkflowDocument,
};
use serde::{Deserialize, Serialize};
use tokio::time::{sleep, timeout, Instant};

type Fallible = Result<(), Box<dyn std::error::Error>>;

fn clock() -> Clock {
    tokio_clock("2026-03-02T09:00:00Z")
}

const SOON: Duration = Duration::from_secs(20);
const DAY: Duration = Duration::from_secs(86_400);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Trip {
    to: String,
}

const TRIP: DirectorName<Trip, String> = DirectorName::new("travel/trip");

fn oslo() -> Trip {
    Trip { to: "Oslo".into() }
}

/// Books a seat.
#[tool]
async fn book(to: String) -> Result<String, Failure> {
    Ok(format!("seat to {to}"))
}

/// Asks somebody who never answers.
#[tool]
async fn hang() -> Result<(), Failure> {
    std::future::pending().await
}

/// Charges a card that is refused.
#[tool]
async fn charge() -> Result<(), Failure> {
    Err(Failure::new("card-declined", "no money on it"))
}

/// Asks the manager, whose no is a failure.
async fn approved(flow: &Flow) -> Result<(), Failure> {
    let answer = flow.ask(Gate::approval("manager")).await?;
    let why = || Failure::new("denied", answer.reason.clone().unwrap_or_default());
    answer.is_approved().then_some(()).ok_or_else(why)
}

async fn trip(flow: Flow, trip: Trip) -> Result<String, Failure> {
    let seat = flow.call(book { to: trip.to }).await?;
    approved(&flow).await?;
    approved(&flow).await?;
    Ok(seat)
}

fn trips(version: &str) -> Workflow {
    Workflow::new(TRIP, version, trip).tools([book::tool()])
}

/// Does nothing that a run of the other did.
fn naps(version: &str) -> Workflow {
    Workflow::new(TRIP, version, |flow: Flow, _: Trip| async move {
        flow.sleep(DAY).await;
        Ok::<_, Failure>("rested".to_string())
    })
}

/// A run of one function, whose input is nothing.
macro_rules! simple {
    ($version:literal, $function:expr) => {
        Workflow::new("simple", $version, $function).tools([
            book::tool(),
            hang::tool(),
            charge::tool(),
        ])
    };
}

fn worker(stores: &Stores, director: impl Director + 'static) -> LocalRuntime {
    let worker = LocalRuntime::builder().stores(stores.clone());
    worker.director(director).build().unwrap()
}

fn code(error: &RuntimeError) -> &str {
    error.code().unwrap_or("none")
}

async fn soon<T>(work: impl std::future::Future<Output = T>) -> T {
    timeout(SOON, work).await.expect("it took too long")
}

#[tokio::test]
async fn a_run_is_begun_asked_and_ended_with_none_of_its_code() -> Fallible {
    let stores = Stores::in_memory();
    let runs = Runs::over(stores.clone());
    let run = runs.start(TRIP, &oslo()).run_id("b-1").await?;
    let to_rome = json!({ "to": "Rome" });
    runs.start("travel/trip", &to_rome).run_id("b-2").await?;
    runs.start(&"travel/trip".to_string(), &to_rome).await?;
    let taken = runs.start(TRIP, &oslo()).run_id("b-1").await;
    assert_eq!(code(&taken.unwrap_err()), "run-exists");
    let live = runs.live().await?;
    let ids: Vec<&str> = live.iter().map(|run| run.id().as_str()).collect();
    assert_eq!((ids.len(), &ids[1..]), (3, &["b-2", "b-1"][..]));

    let _worker = worker(&stores, trips("1"));
    soon(async {
        for asked in ["manager", "manager-2"] {
            // The one answered is not given again, though the worker may not
            // have heard of the answer yet.
            let gate = run.gate("manager").await?;
            assert_eq!(gate.gate_id.as_str(), asked);
            run.answer(&gate, GateAnswer::approved()).await?;
        }
        assert_eq!(run.output::<String>().await?, "seat to Oslo");
        Ok::<_, RuntimeError>(())
    })
    .await?;
    assert_eq!(runs.live().await?.len(), 2);
    let why = runs.open("nobody").await.unwrap_err();
    assert_eq!(code(&why), "no-such-run");
    Ok(())
}

#[tokio::test]
async fn follow_tells_each_event_once_however_often_it_is_let_go_of() -> Fallible {
    let stores = Stores::in_memory();
    let run = Runs::over(stores.clone()).start(TRIP, &oslo()).await?;
    let _worker = worker(&stores, trips("1"));
    let mut news = run.follow(0);
    let mut heard: Vec<Event> = Vec::new();
    soon(async {
        let mut answered = 0;
        loop {
            tokio::select! {
                biased;
                () = sleep(Duration::from_micros(300)) => {}
                event = news.next() => match event? {
                    Some(event) => {
                        if event.payload.kind() == "gate.opened" {
                            answered += 1;
                            let gate = run.gate("manager").await?;
                            run.answer(&gate, GateAnswer::approved()).await?;
                        }
                        heard.push(event);
                    }
                    None => break,
                }
            }
        }
        assert_eq!(answered, 2);
        Ok::<_, RuntimeError>(())
    })
    .await?;
    assert_eq!(heard, run.events().await?);
    // It stays over, and one that begins later is told the rest alone.
    assert!(news.next().await?.is_none());
    let (last, before) = (heard.len() as u64, heard.len() as u64 - 2);
    assert!(run.follow(last).next().await?.is_none());
    assert_eq!(run.follow(before).next().await?.unwrap().seq, before + 1);
    Ok(())
}

#[tokio::test]
async fn a_long_log_is_followed_to_its_end() -> Fallible {
    let stores = Stores::in_memory();
    let many = simple!("1", |flow: Flow, (): ()| async move {
        for _ in 0..200 {
            flow.call(book { to: "Oslo".into() }).await?;
        }
        Ok::<_, Failure>(())
    });
    let _worker = worker(&stores, many);
    let run = Runs::over(stores).start("simple", &()).await?;
    let mut news = run.follow(0);
    let mut last = 0;
    while let Some(event) = soon(news.next()).await? {
        assert_eq!(event.seq, last + 1);
        last = event.seq;
    }
    assert!(last > 600, "{last}");
    Ok(())
}

/// A clock that can be put forward.
fn wound() -> (Clock, Arc<AtomicI64>) {
    let ahead = Arc::new(AtomicI64::new(0));
    let (by, now) = (ahead.clone(), system_clock());
    let clock = move || -> IsoTime {
        let now = instant_ms(&now()).unwrap();
        iso_ms(now + by.load(Ordering::SeqCst))
    };
    (Arc::new(clock), ahead)
}

#[test]
fn a_run_is_followed_across_the_death_of_the_process_it_ran_in() -> Fallible {
    let (clock, ahead) = wound();
    let stores = Stores::in_memory_at(&clock);
    let two_parts = |flow: Flow, (): ()| async move {
        flow.call(book { to: "Oslo".into() }).await?;
        // A prompt end of the first process finds it here.
        flow.sleep(Duration::from_millis(400)).await;
        flow.call(book { to: "Rome".into() }).await
    };
    let first = tokio::runtime::Runtime::new()?;
    let mut heard = Vec::new();
    first.block_on(async {
        let _worker = worker(&stores, simple!("1", two_parts));
        let run = Runs::over(stores.clone()).start("simple", &());
        let run = run.run_id("a").await?;
        let mut news = run.follow(0);
        while let Some(event) = soon(news.next()).await? {
            heard.push(event.seq);
            if event.payload.kind() == "timer.set" {
                break;
            }
        }
        Ok::<_, RuntimeError>(())
    })?;
    // Killed: nothing of it runs any more, and no lease was given back.
    first.shutdown_background();
    ahead.store(60_000, Ordering::SeqCst);

    tokio::runtime::Runtime::new()?.block_on(async {
        let _worker = worker(&stores, simple!("1", two_parts));
        let run = Runs::over(stores.clone()).open("a").await?;
        let mut news = run.follow(*heard.last().unwrap());
        while let Some(event) = soon(news.next()).await? {
            heard.push(event.seq);
        }
        assert_eq!(run.output::<String>().await?, "seat to Rome");
        let all: Vec<u64> = (1..=run.events().await?.len() as u64).collect();
        assert_eq!(heard, all);
        Ok(())
    })
}

/// Asks beside a call that never answers: whoever waits for the gate must be
/// woken by its opening alone.
async fn asks_beside_a_silent_call(flow: Flow, (): ()) -> Result<(), Failure> {
    let ask = approved(&flow);
    let silent = flow.call(hang {});
    let (silent, asked) = tokio::join!(silent, ask);
    silent.and(asked)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_beside_a_call_that_never_answers_is_seen_each_time() -> Fallible {
    let silent = simple!("1", asks_beside_a_silent_call);
    let shared = worker(&Stores::in_memory(), silent.clone());
    // On stores of its own nobody looks again: a wake lost is lost for good.
    let alone = LocalRuntime::builder().build()?;
    for nth in 0..100 {
        for runtime in [&alone, &shared] {
            let run = runtime.start(&silent, ()).await?;
            let begun = Instant::now();
            let gate = timeout(SOON, run.gate("manager")).await;
            let gate = gate.unwrap_or_else(|_| panic!("run {nth} was not seen to ask"))?;
            assert!(begun.elapsed() < Duration::from_secs(4), "run {nth}");
            run.answer(&gate, GateAnswer::approved()).await?;
            // Answered while the call goes on, so not to be given again.
            let again = timeout(Duration::from_millis(1), run.gate("manager"));
            assert!(again.await.is_err(), "run {nth}");
        }
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn many_gates_are_waited_for_at_once() -> Fallible {
    let stores = Stores::in_memory();
    let _worker = worker(&stores, simple!("1", asks_beside_a_silent_call));
    let runs = Runs::over(stores);
    let mut waiting = tokio::task::JoinSet::new();
    for _ in 0..100 {
        let run = runs.start("simple", &()).await?;
        waiting.spawn(async move { run.gate("manager").await.map(|gate| gate.run_id) });
    }
    let mut asked = HashSet::new();
    while let Some(gate) = soon(waiting.join_next()).await {
        asked.insert(gate??);
    }
    assert_eq!(asked.len(), 100);
    Ok(())
}

/// While another process holds the run for the length of a call, this one
/// tries to take it for the message it sent, and hears of nothing.
#[tokio::test(start_paused = true)]
async fn a_gate_another_process_opens_is_seen_while_this_one_waits_for_its_turn() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let late = simple!("1", |flow: Flow, (): ()| async move {
        let silent = flow.call(hang {});
        let ask = async {
            flow.sleep(Duration::from_secs(60)).await;
            approved(&flow).await
        };
        let (silent, asked) = tokio::join!(silent, ask);
        silent.and(asked)
    });
    let (one, other) = (worker(&stores, late.clone()), worker(&stores, late));
    let run = one.runs().start("simple", &()).await?;
    while run.standing().await?.waiting.len() < 2 {
        sleep(Duration::from_millis(10)).await;
    }
    let holder = run.standing().await?.holder.unwrap().executor_id;
    for runtime in [&one, &other] {
        let run = runtime.open(run.id()).await?;
        run.send("hurry").await?;
        let gate = timeout(Duration::from_secs(70), run.gate("manager")).await?;
        assert_eq!(gate?.gate_id.as_str(), "manager");
    }
    assert_eq!(run.standing().await?.holder.unwrap().executor_id, holder);
    Ok(())
}

/// Between a message, a child's end and the gate they lead to, a run is in
/// nobody's hands for a moment: it is no reason to say that it will not ask.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_that_is_on_its_way_is_never_refused() -> Fallible {
    const QUICK: DirectorName<(), ()> = DirectorName::new("quick");
    let quick = Workflow::new(QUICK, "1", |flow: Flow, (): ()| async move {
        flow.now().await;
        Ok::<_, Failure>(())
    });
    let asks = Workflow::new("asks", "1", |flow: Flow, (): ()| async move {
        flow.message().await?;
        flow.child(QUICK, &()).await?;
        approved(&flow).await
    });
    let asks = asks.child(quick);
    let stores = Stores::in_memory();
    let worker = worker(&stores, asks);
    // A front looks every 50 ms, and hears of nothing.
    for (runs, times) in [(Runs::over(stores), 40), (worker.runs(), 200)] {
        for nth in 0..times {
            let run = runs.start("asks", &()).await?;
            if nth % 2 == 0 {
                soon(run.settled()).await?;
            }
            run.send("go on").await?;
            let gate = soon(run.gate("manager")).await;
            assert!(gate.is_ok(), "run {nth}: {gate:?}");
        }
    }
    Ok(())
}

#[tokio::test]
async fn a_gate_that_cannot_come_is_refused_with_what_is_asked() -> Fallible {
    let stores = Stores::in_memory();
    let runs = Runs::over(stores.clone());
    let _worker = worker(&stores, trips("1"));
    let run = runs.start(TRIP, &oslo()).await?;
    let why = soon(run.gate("manger")).await.unwrap_err();
    assert_eq!(code(&why), "no-such-gate");
    assert_eq!(
        why.to_string(),
        "no-such-gate: the run waits for a person and does not ask manger: it asks manager"
    );
    let gate = run.gate("manager").await?;
    run.answer(&gate, GateAnswer::denied("too far")).await?;
    let why = soon(run.gate("manager")).await.unwrap_err();
    assert!(matches!(&why, RuntimeError::Failed(_)), "{why}");
    assert_eq!(code(&why), "denied");

    let run = runs.start(TRIP, &oslo()).await?;
    run.gate("manager").await?;
    run.cancel("enough").await?;
    // The gate may be open still when the cancel is sent, and is given.
    soon(run.ended()).await?;
    let why = run.gate("manager").await.unwrap_err();
    assert!(matches!(why, RuntimeError::Cancelled), "{why}");
    Ok(())
}

#[tokio::test]
async fn a_run_that_completed_says_whether_it_asked() -> Fallible {
    let runtime = LocalRuntime::builder().build()?;
    let once = simple!(
        "1",
        |flow: Flow, (): ()| async move { approved(&flow).await }
    );
    let run = runtime.start(&once, ()).await?;
    let gate = run.gate("manager").await?;
    run.answer(&gate, GateAnswer::approved()).await?;
    let why = soon(run.gate("clerk")).await.unwrap_err();
    assert_eq!(code(&why), "run-ended");
    assert!(why
        .to_string()
        .ends_with("the run completed, and never asked clerk"));
    let why = run.gate("manager").await.unwrap_err();
    let is = "the run completed: manager was asked, and is over";
    assert!(why.to_string().ends_with(is), "{why}");
    Ok(())
}

#[tokio::test]
async fn a_run_that_waits_for_no_person_says_for_what() -> Fallible {
    let runtime = LocalRuntime::builder()
        .inference(Scripted::new([say("Hello!")]))
        .build()?;
    let chat = Agent::new("chat").conversation();
    let run = runtime.start(&chat, "Hi").await?;
    let why = soon(run.gate("manager")).await.unwrap_err();
    let is = "no-such-gate: the run waits for a message and does not ask manager";
    assert_eq!(why.to_string(), is);
    let paid = simple!("1", |flow: Flow, (): ()| async move {
        const PAID: corbits_core::SignalName<u32> = corbits_core::SignalName::new("paid");
        flow.signal(PAID).await
    });
    let run = runtime.start(&paid, ()).await?;
    let why = soon(run.gate("manager")).await.unwrap_err();
    let is = "no-such-gate: the run waits for a signal and does not ask manager: it awaits paid";
    assert_eq!(why.to_string(), is);
    Ok(())
}

#[tokio::test]
async fn a_gate_of_a_run_it_started_is_its_too() -> Fallible {
    let stores = Stores::in_memory();
    let parent = Workflow::new("agency", "1", |flow: Flow, trip: Trip| async move {
        flow.child(TRIP, &trip).await
    });
    let _worker = worker(&stores, parent.child(trips("1")));
    let run = Runs::over(stores).start("agency", &oslo()).await?;
    soon(async {
        for asked in ["manager", "manager-2"] {
            let gate = run.gate("manager").await?;
            assert_eq!(gate.gate_id.as_str(), asked);
            assert_eq!(gate.parent_run_id.as_ref(), Some(run.id()));
            run.answer(&gate, GateAnswer::approved()).await?;
        }
        assert_eq!(run.output::<String>().await?, "seat to Oslo");
        Ok(())
    })
    .await
}

#[tokio::test(start_paused = true)]
async fn a_run_nobody_takes_is_waited_for_as_long_as_a_lease_lasts() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let runs = Runs::over(stores.clone());
    let run = runs.start(TRIP, &oslo()).run_id("b-2").await?;
    let words = "run b-2 is decided by travel/trip, and no worker took it in 30 s";
    let waits_for: [fn(Run) -> _; 4] = [
        |run| Box::pin(async move { run.gate("manager").await.map(|_| ()) }) as Waiting,
        |run| Box::pin(async move { run.settled().await.map(|_| ()) }),
        |run| Box::pin(async move { run.ended().await.map(|_| ()) }),
        |run| Box::pin(async move { run.output::<String>().await.map(|_| ()) }),
    ];
    for wait in waits_for {
        // Each waits anew.
        let begun = Instant::now();
        let why = wait(run.clone()).await.unwrap_err();
        assert!(matches!(why, RuntimeError::Unresolved { .. }), "{why}");
        assert_eq!(why.to_string(), words);
        let waited = begun.elapsed();
        let about = Duration::from_secs(30)..Duration::from_secs(31);
        assert!(about.contains(&waited), "{waited:?}");
    }
    let standing = run.standing().await?;
    assert_eq!((standing.phase, &standing.hash), (None, &None));
    assert_eq!(standing.status, RunStatus::Running);
    assert!(standing.unheld_for >= Some(Duration::from_secs(120)));
    let said = "b-2  travel/trip  not taken: no worker has had it for 2 min";
    assert_eq!(standing.to_string(), said);

    // One who comes late is in time for whoever waits.
    let late = run.clone();
    let late = tokio::spawn(async move { late.gate("manager").await });
    sleep(Duration::from_secs(29)).await;
    let _worker = worker(&stores, trips("1"));
    assert_eq!(late.await??.gate_id.as_str(), "manager");
    // From now on it is only slow, however long a person takes.
    let ended = timeout(DAY, run.ended()).await;
    assert!(ended.is_err());
    Ok(())
}

type Waiting =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), RuntimeError>> + Send>>;

/// A run of the first version that waits for its manager.
async fn waiting_trip(runs: &Runs, run_id: &str) -> Result<Run, RuntimeError> {
    let run = runs.start(TRIP, &oslo()).run_id(run_id).await?;
    soon(run.gate("manager")).await?;
    Ok(run)
}

#[tokio::test]
async fn what_a_version_does_not_fit_is_known_before_it_is_deployed() -> Fallible {
    let stores = Stores::in_memory();
    let runs = Runs::over(stores.clone());
    let worker = worker(&stores, trips("1"));
    let run = waiting_trip(&runs, "b-1").await?;
    // One nobody decided on yet fits anything, and one of another director is
    // no matter of this one's.
    let other = Workflow::new("other", "1", |flow: Flow, (): ()| async move {
        approved(&flow).await
    });
    let other = worker.start(&other, ()).await?;
    soon(other.gate("manager")).await?;

    // Over a front, which holds none of the modules the log's events are of.
    assert_eq!(runs.misfits(&trips("2")).await?.len(), 0);
    let misfits = runs.misfits(&naps("2")).await?;
    let [(misfit, why)] = &misfits[..] else {
        panic!("{misfits:?}");
    };
    assert_eq!(misfit.id(), run.id());
    assert!(matches!(why, Misfit::Changed { .. }), "{why}");
    assert_eq!(worker.runs().misfits(&naps("2")).await?.len(), 1);
    // Held beside the first, it takes no run of it.
    worker.serving().director(naps("2"))?;
    assert_eq!(worker.misfits().await?.len(), 0);
    // Were it alone, it would.
    assert!(worker.serving().forget(TRIP.as_str(), trips("1").hash()));
    assert_eq!(worker.misfits().await?.len(), 1);
    Ok(())
}

#[tokio::test]
async fn a_parked_run_says_so_wherever_it_is_asked_and_is_resumed() -> Fallible {
    let stores = Stores::in_memory();
    let runs = Runs::over(stores.clone());
    let worker = worker(&stores, trips("1"));
    let run = waiting_trip(&runs, "b-1").await?;
    let why = run.resume().await.unwrap_err();
    let words = "not-parked: the run is not parked: it waits for a person at manager";
    assert_eq!(why.to_string(), words);

    worker.serving().replace(naps("2"))?;
    run.answer("manager", GateAnswer::approved()).await?;
    let report = soon(run.settled()).await?;
    assert_eq!(report.gates[0].gate_id.as_str(), "durable-changed-1");
    let why = soon(run.gate("manager")).await.unwrap_err();
    assert!(matches!(&why, RuntimeError::Failed(_)), "{why}");
    assert_eq!(code(&why), "durable-changed");
    assert!(why.to_string().contains("parked at gate durable-changed-1"));

    let standing = run.standing().await?;
    assert_eq!(standing.phase, Some(Phase::Parked));
    assert!(matches!(standing.parked, Some(Misfit::Changed { .. })));
    let said = standing.to_string();
    let [first, second] = said.lines().collect::<Vec<_>>()[..] else {
        panic!("{said}");
    };
    assert!(first.starts_with("b-1  travel/trip  parked for "), "{said}");
    assert!(
        second.starts_with("  parked at durable-changed-1: "),
        "{said}"
    );

    // Tried again by code that does not fit either, it is parked again.
    run.resume().await?;
    let gate = soon(run.gate("durable-changed-2")).await?;
    assert_eq!(gate.run_id, *run.id());
    // By code that does, it goes on where it was.
    assert_eq!(worker.misfits().await?.len(), 1);
    worker.serving().replace(trips("1"))?;
    assert_eq!(worker.misfits().await?.len(), 0);
    run.resume().await?;
    // Said twice, it is done once.
    run.resume().await?;
    let gate = soon(run.gate("manager")).await?;
    assert_eq!(gate.gate_id.as_str(), "manager-2");
    run.answer(&gate, GateAnswer::approved()).await?;
    assert_eq!(soon(run.output::<String>()).await?, "seat to Oslo");
    let why = run.resume().await.unwrap_err();
    assert!(why.to_string().ends_with("not parked: it completed"));
    Ok(())
}

/// Asks someone.
#[tool]
fn question(input: String) -> corbits_core::ToolAnswer {
    corbits_core::ToolAnswer::ask(json!(input))
}

#[tokio::test]
async fn a_parked_document_is_stopped_by_its_gate() -> Fallible {
    let load = |step: &str| {
        let steps = json!({ step: { "tool": "question", "input": { "literal": "?" } } });
        let document = WorkflowDocument::from_json(json!({ "id": "order", "steps": steps }));
        let registry = Registry::new().tool(question::tool());
        document.map(|document| registry.load(&document).unwrap())
    };
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&load("manager")?, ()).await?;
    // Its gate has an id of its own, `answer-manager-1`.
    let gate = soon(run.gate("manager")).await?;
    // What it is not parked at is not denied: a document has no such stop.
    let why = run.stop("sold out").await.unwrap_err();
    assert_eq!(code(&why), "unknown-module");
    runtime.serving().replace(load("clerk")?)?;
    run.answer(&gate, GateAnswer::content("yes")).await?;
    let why = soon(run.gate("clerk")).await.unwrap_err();
    assert_eq!(code(&why), "workflow-changed");
    let standing = run.standing().await?;
    let Some(Misfit::Steps { gone, .. }) = &standing.parked else {
        panic!("{standing:?}");
    };
    assert_eq!(gone, &["manager"]);
    run.stop("sold out").await?;
    let report = soon(run.ended()).await?;
    assert_eq!(report.status, RunStatus::Failed);
    Ok(())
}

#[tokio::test]
async fn a_version_that_replaces_takes_the_runs_started_here_too() -> Fallible {
    let runtime = LocalRuntime::builder().build()?;
    let later = Workflow::new(TRIP, "2", |flow: Flow, to: Trip| async move {
        trip(flow, to).await.map(|seat| format!("{seat}, by train"))
    });
    let later = later.tools([book::tool()]);
    let answers = |run: Run| async move {
        for _ in 0..2 {
            let gate = run.gate("manager").await?;
            run.answer(&gate, GateAnswer::approved()).await?;
        }
        run.output::<String>().await
    };
    // Kept beside it, the first goes on with its run.
    let run = runtime.start(&trips("1"), oslo()).await?;
    soon(run.gate("manager")).await?;
    runtime.serving().director(later.clone())?;
    assert_eq!(soon(answers(run)).await?, "seat to Oslo");
    // Replaced or forgotten, it does not.
    let run = runtime.start(&trips("1"), oslo()).await?;
    soon(run.gate("manager")).await?;
    runtime.serving().replace(later.clone())?;
    assert_eq!(soon(answers(run)).await?, "seat to Oslo, by train");
    let run = runtime.start(&trips("1"), oslo()).await?;
    soon(run.gate("manager")).await?;
    runtime.serving().director(later)?;
    assert!(runtime.serving().forget(TRIP.as_str(), trips("1").hash()));
    assert_eq!(soon(answers(run)).await?, "seat to Oslo, by train");
    Ok(())
}

/// Charges, and is told twice that the bank is busy.
fn busy_bank() -> Workflow {
    /// Asks the bank.
    #[tool]
    async fn pay(cents: u32) -> Result<(), Failure> {
        if cents == 1 {
            return Err(Failure::new("card-busy", "try later"));
        }
        std::future::pending().await
    }
    let flow = |flow: Flow, (): ()| async move {
        sleep(Duration::ZERO).await;
        let card = flow.call(pay { cents: 1 }).named("charge");
        card.retry(3, Duration::from_secs(60)).await
    };
    Workflow::new("shop/pay", "1", flow).tool(pay::tool())
}

#[tokio::test(start_paused = true)]
async fn a_standing_says_which_step_waits_since_when_and_after_what() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let _worker = LocalRuntime::builder()
        .stores(stores.clone())
        .name("worker-7")
        .director(busy_bank())
        .director(simple!("1", asks_beside_a_silent_call))
        .build()?;
    let runs = Runs::over(stores);
    let run = runs.start("shop/pay", &()).run_id("p-1").await?;
    sleep(Duration::from_secs(30)).await;
    let standing = run.standing().await?;
    let [waiting] = &standing.waiting[..] else {
        panic!("{standing:?}");
    };
    assert_eq!((&*waiting.step, waiting.attempt), ("charge", 2));
    assert!(matches!(waiting.on, WaitsFor::Until(_)), "{waiting:?}");
    let why = waiting.last_error.as_ref();
    assert_eq!(why.and_then(Failure::code), Some("card-busy"));
    // When it was first begun, and not since the attempt it is on.
    let late = instant_ms(&waiting.since).zip(instant_ms(&standing.started));
    assert!(late.is_some_and(|(since, started)| since - started < 1_000));
    assert_eq!(
        (standing.phase, standing.holder),
        (Some(Phase::Running), None)
    );

    let run = runs.start("simple", &()).run_id("s-1").await?;
    run.gate("manager").await?;
    sleep(Duration::from_secs(14_700)).await;
    let standing = run.standing().await?;
    let on: Vec<_> = standing.waiting.iter().map(|w| w.on.to_string()).collect();
    assert_eq!(on.iter().collect::<HashSet<_>>().len(), 2);
    let holder = standing.holder.as_ref().unwrap();
    assert_eq!(holder.executor_id.as_str(), "worker-7");
    let said = standing.to_string();
    let mut lines: Vec<&str> = said.lines().collect();
    lines[1..3].sort_unstable();
    let is = [
        "s-1  simple  running for 4 h 5 min",
        "  waits at hang, for tool hang, 4 h 5 min",
        "  waits at manager, for a person, 4 h 5 min",
        "  held by worker-7",
    ];
    assert_eq!(lines, is);
    Ok(())
}

#[tokio::test]
async fn a_run_that_failed_says_at_which_step_in_its_standing_and_to_on_problem() -> Fallible {
    let told: Arc<Mutex<Vec<String>>> = Arc::default();
    let hear = told.clone();
    let runtime = LocalRuntime::builder()
        .on_problem(move |run_id, why| {
            let run_id = run_id.map_or("the stores", |run_id| run_id.as_str());
            hear.lock().unwrap().push(format!("{run_id}: {why}"));
        })
        .build()?;
    let declined = simple!("1", |flow: Flow, (): ()| async move {
        flow.call(charge {}).await
    });
    let run = runtime.start(&declined, ()).run_id("a").await?;
    soon(run.ended()).await?;
    let standing = run.standing().await?;
    let failed = standing.failed_at.as_ref().unwrap();
    assert_eq!(failed.step.as_deref(), Some("charge"));
    assert_eq!(failed.error.code(), Some("card-declined"));
    assert_eq!(
        (standing.phase, &standing.waiting[..]),
        (Some(Phase::Ended), &[][..])
    );
    assert_eq!((&standing.holder, standing.unheld_for), (&None, None));
    let said = standing.to_string();
    let words = "failed at step charge: card-declined: no money on it";
    assert!(said.starts_with("a  simple  failed after "), "{said}");
    assert!(said.ends_with(&format!("\n  {words}")), "{said}");

    // An error of the function's own is no step's.
    let own = simple!("2", |flow: Flow, (): ()| async move {
        let _ = flow.call(charge {}).await;
        Err::<(), _>(Failure::new("mine", "no"))
    });
    let run = runtime.start(&own, ()).run_id("b").await?;
    soon(run.ended()).await?;
    let failed = run.standing().await?.failed_at.unwrap();
    assert_eq!((failed.step, failed.error.code()), (None, Some("mine")));
    let told = told.lock().unwrap().clone();
    assert_eq!(told, [format!("a: {words}"), "b: failed: mine: no".into()]);
    Ok(())
}

#[tokio::test]
async fn what_a_cancel_left_is_in_the_standing() -> Fallible {
    let runtime = LocalRuntime::builder()
        .inference(Scripted::new([say("Hello!")]))
        .build()?;
    // An agent has no steps, and waits for what is said next.
    let agent = Agent::new("chat").conversation();
    let run = runtime.start(&agent, "Hi").run_id("c").await?;
    soon(run.settled()).await?;
    let standing = run.standing().await?;
    assert_eq!(standing.waiting.len(), 1);
    assert_eq!(standing.waiting[0].on, WaitsFor::Message);
    let said = standing.to_string();
    assert!(said.contains("\n  waits for a message, 0 s"), "{said}");
    run.cancel("enough").await?;
    soon(run.ended()).await?;
    let standing = run.standing().await?;
    assert_eq!(standing.status, RunStatus::Cancelled);
    assert_eq!(standing.failed_at, None);
    // A log that was saved says the same, but for whose hands it is in.
    let saved = Standing::of(&run.events().await?)?;
    assert_eq!(saved.last_event, standing.last_event);
    assert_eq!(saved.read_at, saved.last_event);
    let why = Standing::of(&[]).unwrap_err();
    assert_eq!(why.to_string(), "no-such-run: the log has no events");
    Ok(())
}

#[tokio::test]
async fn on_event_hears_all_that_is_written_as_the_log_has_it() -> Fallible {
    let heard: Arc<Mutex<Vec<Event>>> = Arc::default();
    let hear = heard.clone();
    let runtime = LocalRuntime::builder()
        .on_event(move |event| hear.lock().unwrap().push(event.clone()))
        .build()?;
    let run = runtime.start(&trips("1"), oslo()).await?;
    for _ in 0..2 {
        let gate = soon(run.gate("manager")).await?;
        run.answer(&gate, GateAnswer::approved()).await?;
    }
    soon(run.ended()).await?;
    let log = run.events().await?;
    let heard = heard.lock().unwrap().clone();
    assert_eq!(heard, log);
    let lines: Vec<String> = heard.iter().map(ToString::to_string).collect();
    assert_eq!(lines[0], "1 run.started travel/trip");
    let has = |end: &str| lines.iter().any(|line| line.ends_with(end));
    for line in [
        " step.started book",
        " intent.tools.run book-1, tool book",
        " outcome.tools.run book-1",
        " step.completed book",
        " gate.opened manager-2",
        " input.answer manager",
        " run.completed",
    ] {
        assert!(has(line), "{line}: {lines:#?}");
    }
    Ok(())
}

#[tokio::test]
async fn an_on_event_that_panics_is_told_of_and_stops_no_run() -> Fallible {
    let told: Arc<Mutex<Vec<String>>> = Arc::default();
    let hear = told.clone();
    let runtime = LocalRuntime::builder()
        .on_event(|event| assert!(event.seq != 1, "not {event}"))
        .on_problem(move |_, why| hear.lock().unwrap().push(why.to_string()))
        .build()?;
    let run = runtime.start(&trips("1"), oslo()).await?;
    soon(run.gate("manager")).await?;
    let told = told.lock().unwrap().clone();
    assert_eq!(told, ["on_event panicked: not 1 run.started travel/trip"]);
    Ok(())
}

#[derive(Serialize, Deserialize, Shaped)]
struct Nothing {}

/// Counts the most that are at work at once.
#[derive(Clone, Default)]
struct Busy(Arc<(AtomicUsize, AtomicUsize)>);

impl Busy {
    fn work(&self) -> corbits_core::Tool {
        let busy = self.clone();
        corbits_core::Tool::new(
            "work",
            "Works.",
            move |_: Nothing, _: corbits_core::ToolUse| {
                let busy = busy.clone();
                async move {
                    let now = busy.0 .0.fetch_add(1, Ordering::SeqCst) + 1;
                    busy.0 .1.fetch_max(now, Ordering::SeqCst);
                    sleep(Duration::from_secs(1)).await;
                    busy.0 .0.fetch_sub(1, Ordering::SeqCst);
                    Ok::<_, Failure>(())
                }
            },
        )
    }

    fn most(&self) -> usize {
        self.0 .1.load(Ordering::SeqCst)
    }
}

const WORK: corbits_core::ToolName<Nothing, ()> = corbits_core::ToolName::new("work");

#[tokio::test(start_paused = true)]
async fn no_more_runs_are_worked_on_at_once_than_told() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let busy = Busy::default();
    let works = Workflow::new("works", "1", |flow: Flow, (): ()| async move {
        flow.call_tool(WORK, &Nothing {}).await?;
        approved(&flow).await?;
        flow.call_tool(WORK, &Nothing {}).await
    });
    let works = works.tool(busy.work());
    let family = Workflow::new("family", "1", |flow: Flow, (): ()| async move {
        const WORKS: DirectorName<(), ()> = DirectorName::new("works");
        flow.child(WORKS, &()).await
    });
    let one = LocalRuntime::builder()
        .stores(stores.clone())
        .concurrency(1);
    let one = one.director(family.child(works.clone())).build()?;
    // Each waits for a person in the end, and holds up no other. A child of
    // one that waits for it gets its turn.
    let mut runs = vec![one.runs().start("family", &()).await?];
    for _ in 0..4 {
        runs.push(one.start(&works, ()).await?);
    }
    let begun = Instant::now();
    for run in &runs {
        run.gate("manager").await?;
    }
    assert_eq!((begun.elapsed().as_secs(), busy.most()), (5, 1));
    // One in line is held by nobody, so another process takes it.
    let other = worker(&stores, works.clone());
    for run in &runs {
        let gate = run.gate("manager").await?;
        run.answer(&gate, GateAnswer::approved()).await?;
    }
    let begun = Instant::now();
    for run in &runs {
        run.output::<()>().await?;
    }
    assert!(
        begun.elapsed() < Duration::from_secs(4),
        "{:?}",
        begun.elapsed()
    );
    drop(other);

    let none = LocalRuntime::builder().concurrency(0).build().unwrap_err();
    assert!(matches!(none, BuildError::NoConcurrency));
    assert_eq!(none.to_string(), "concurrency(0) would run nothing");
    let nameless = LocalRuntime::builder().name("No Name").build().unwrap_err();
    assert!(matches!(nameless, BuildError::Name(_)), "{nameless}");
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_shutdown_lets_the_runs_under_way_come_to_rest_for_as_long_as_told() -> Fallible {
    for (drain, finished) in [(0, false), (5, true)] {
        let stores = Stores::in_memory_at(&clock());
        let busy = Busy::default();
        let works = Workflow::new("works", "1", |flow: Flow, (): ()| async move {
            flow.call_tool(WORK, &Nothing {}).await?;
            approved(&flow).await
        });
        let runtime = LocalRuntime::builder()
            .stores(stores.clone())
            .director(works.tool(busy.work()))
            .drain(Duration::from_secs(drain))
            .build()?;
        let runs = Runs::over(stores);
        let run = runs.start("works", &()).await?;
        while busy.most() == 0 {
            sleep(Duration::from_millis(10)).await;
        }
        let begun = Instant::now();
        runtime.shutdown().await;
        assert!(begun.elapsed() < Duration::from_secs(2));
        let is_open = !run.report().await?.gates.is_empty();
        assert_eq!(is_open, finished, "drain {drain}");
        assert_eq!(run.standing().await?.holder, None);
        // A run started now is not begun by one that shut down.
        let late = runs.start("works", &()).await?;
        sleep(Duration::from_secs(1)).await;
        assert_eq!(late.standing().await?.phase, None);
    }
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_run_no_worker_holds_is_ended_by_a_cancel_and_then_removed() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    // One that works on others is no help, and no hindrance.
    let _worker = worker(&stores, trips("1"));
    let runs = Runs::over(stores.clone());
    let run = runs.start("nobody/knows", &()).run_id("lost").await?;
    run.cancel("a slip of the pen").await?;

    let why = run.remove(&Removal::Run).await.unwrap_err();
    assert_eq!(code(&why), "run-live");
    assert!(why.to_string().ends_with("wait for it by `ended`"), "{why}");
    let said = run.standing().await?.to_string();
    assert!(said.ends_with("\n  a cancel waits for a worker"), "{said}");

    let begun = Instant::now();
    assert_eq!(run.ended().await?.status, RunStatus::Cancelled);
    assert!(begun.elapsed() < Duration::from_secs(10));
    assert_eq!(runs.live().await?.len(), 0);
    run.remove(&Removal::Run).await?;
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_worker_ends_a_cancelled_run_it_has_no_director_for() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let worker = worker(&stores, trips("1"));
    let runs = Runs::over(stores.clone());
    runs.start("nobody/knows", &()).run_id("lost").await?;
    sleep(SOON).await; // It was seen, and left alone.

    // The process that cancels it is gone at once.
    runs.open("lost").await?.cancel("a slip of the pen").await?;
    drop(runs);
    sleep(SOON).await;
    let lost = worker.open("lost").await?;
    assert_eq!(lost.standing().await?.status, RunStatus::Cancelled);
    assert_eq!(worker.runs().live().await?.len(), 0);
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_conversation_whose_worker_is_gone_is_not_waited_for_without_end() -> Fallible {
    let stores = Stores::in_memory_at(&clock());
    let chat = || {
        let worker = LocalRuntime::builder().stores(stores.clone());
        let worker = worker.inference(Scripted::new(["Hello.", "Still here."]));
        worker.director(Agent::new("desk").conversation()).build()
    };
    let first = chat()?;
    let runs = Runs::over(stores.clone());
    let run = runs.start("desk", "Hi.").run_id("ada").await?;
    run.settled().await?;
    first.shutdown().await;

    // With nothing sent it is settled still, however long.
    sleep(DAY).await;
    run.settled().await?;
    run.send("Are you there?").await?;
    let begun = Instant::now();
    let why = run.settled().await.unwrap_err();
    assert!(matches!(why, RuntimeError::Unheld { .. }), "{why}");
    let words = "run ada is decided by desk, and no worker went on with it in 30 s";
    assert_eq!(why.to_string(), words);
    assert!(begun.elapsed() < Duration::from_secs(31));
    let standing = run.standing().await?;
    assert_eq!(standing.unheard, ["input.message"]);
    assert_eq!(standing.waiting, []);
    let said = standing.to_string();
    assert!(
        said.ends_with("\n  a message waits for a worker, 30 s"),
        "{said}"
    );

    let _second = chat()?;
    assert_eq!(run.settled().await?.reply.as_deref(), Some("Hello."));
    Ok(())
}

/// Sends money back.
#[tool(needs_approval)]
fn refund(euros: u32) -> String {
    format!("{euros} EUR sent back")
}

#[tokio::test]
async fn a_gate_is_told_by_the_name_a_caller_finds_it_by() -> Fallible {
    let model = Scripted::new([corbits_core::testing::call_tool(
        "refund",
        json!({ "euros": 5 }),
    )]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let desk = Agent::new("desk").tool(refund::tool());
    let run = runtime.start(&desk, "My lamp broke.").await?;
    let gate = soon(run.gate("refund")).await?;
    assert_eq!(gate.name(), "refund");
    let standing = run.standing().await?;
    assert_eq!(standing.waiting[0].tool.as_deref(), Some("refund"));
    let said = standing.to_string();
    assert!(
        said.contains("\n  waits for a person to approve refund, "),
        "{said}"
    );

    // One of a step goes by the step.
    let run = runtime.start(&trips("1"), oslo()).await?;
    assert_eq!(soon(run.gate("manager")).await?.name(), "manager");
    Ok(())
}

/// Gives a seat back, but for the airline that is shut.
#[tool]
async fn unbook(to: String) -> Result<(), Failure> {
    Err(Failure::new("shut", format!("no one answers in {to}")).with_retryable(false))
}

/// A trip that books, and fails.
fn doomed() -> Workflow {
    Workflow::new("doomed", "1", |flow: Flow, (): ()| async move {
        let to = String::from("Oslo");
        let seat = flow.call(book { to: to.clone() });
        seat.undo(|_| unbook { to }).await?;
        Err::<(), _>(Failure::new("rained-off", "no trip today"))
    })
    .tool(book::tool())
}

#[tokio::test]
async fn an_undo_that_failed_is_told_of_with_its_step_and_why() -> Fallible {
    let told: Arc<Mutex<Vec<String>>> = Arc::default();
    let hear = told.clone();
    let runtime = LocalRuntime::builder()
        .on_problem(move |_, why| hear.lock().unwrap().push(why.to_string()))
        .build()?;
    let run = runtime.start(&doomed().tool(unbook::tool()), ()).await?;
    let left = "not undone: book (shut: no one answers in Oslo)";
    let why = soon(run.output::<()>()).await.unwrap_err();
    assert_eq!(code(&why), "not-undone");
    assert!(why.to_string().ends_with(left), "{why}");

    let standing = run.standing().await?;
    let failed = standing.failed_at.as_ref().unwrap();
    assert_eq!(failed.not_undone[0].step, "book");
    let why = failed.not_undone[0].why.as_ref().unwrap();
    assert_eq!(why.code(), Some("shut"));
    let said = standing.to_string();
    assert!(said.ends_with(&format!("\n  {left}")), "{said}");
    assert_eq!(said.matches("not undone").count(), 1, "{said}");
    let told = told.lock().unwrap();
    assert!(
        matches!(&told[..], [one] if one.ends_with(left)),
        "{told:?}"
    );
    Ok(())
}

#[tokio::test]
async fn a_step_whose_undo_has_no_tool_is_not_made() -> Fallible {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&doomed(), ()).await?;
    let why = soon(run.output::<()>()).await.unwrap_err();
    assert_eq!(code(&why), corbits_core::workflow::NOT_CARRIED);
    assert!(why.to_string().contains("the tool unbook"), "{why}");
    let standing = run.standing().await?;
    assert_eq!(standing.owed, [] as [&str; 0]);

    // Tools of the runtime serve every director, so they are asked.
    let runtime = LocalRuntime::builder()
        .tools(corbits_core::tool::port_of(vec![
            book::tool(),
            unbook::tool(),
        ]))
        .build()?;
    let run = runtime.start(&doomed(), ()).await?;
    let why = soon(run.output::<()>()).await.unwrap_err();
    assert_eq!(code(&why), "not-undone");
    Ok(())
}

#[test]
#[should_panic(expected = "whose undo calls tool unbook, which it was not given")]
fn a_test_tells_of_an_undo_whose_tool_was_not_given() {
    corbits_core::testing::TestRun::start(doomed(), ());
}
