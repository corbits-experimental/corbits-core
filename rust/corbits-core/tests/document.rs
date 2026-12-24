//! Workflows that are data: what is refused, what is missing, what a hash
//! covers, and what becomes of a run whose document changed.

use std::time::Duration;

use corbits_core::document::{FunctionLibrary, LoadedDocument, NeedKind, Registry, Turn, CHANGED};
use corbits_core::local::LocalRuntimeBuilder;
use corbits_core::state::reduce;
use corbits_core::testing::{Scripted, TestRun};
use corbits_core::workflow::Misfit;
use corbits_core::{
    json, tool, Agent, Director, DirectorName, Failure, Flow, GateAnswer, LocalRuntime, OpenGate,
    RunState, RunStatus, RuntimeError, Stores, ToolAnswer, Workflow, WorkflowDocument,
};
use serde_json::Value;

/// Sets the goods aside.
#[tool]
fn reserve(sku: String) -> String {
    format!("R-{sku}")
}

/// Asks someone.
#[tool]
fn ask(input: String) -> ToolAnswer {
    ToolAnswer::ask(json!(input))
}

/// Sends the goods.
#[tool]
fn ship(input: String) -> String {
    format!("shipped {input}")
}

fn registry() -> Registry {
    Registry::new().tools([reserve::tool(), ask::tool(), ship::tool()])
}

fn document(last: &str) -> WorkflowDocument {
    let document = json!({
        "id": "order",
        "steps": {
            "reserve": { "tool": "reserve" },
            "ask": { "tool": "ask", "after": ["reserve"] },
            last: { "tool": "ship", "after": ["ask"] },
        },
        "output": { "from": format!("steps.{last}.output") },
    });
    made(document)
}

/// A revision that has no step `reserve`, which a run of `ship` did.
fn without(last: &str) -> LoadedDocument {
    let mut document = serde_json::to_value(document(last)).unwrap();
    let steps = document["steps"].as_object_mut().unwrap();
    steps.shift_remove("reserve");
    steps["ask"] = json!({ "tool": "ask" });
    registry().load(&made(document)).unwrap()
}

fn made(document: Value) -> WorkflowDocument {
    WorkflowDocument::from_json(document).unwrap()
}

fn load(last: &str) -> LoadedDocument {
    registry().load(&document(last)).unwrap()
}

fn refused(text: &str) -> String {
    match text.parse::<WorkflowDocument>() {
        Err(why) => why.to_string(),
        Ok(document) => registry().load(&document).unwrap_err().to_string(),
    }
}

#[test]
fn every_problem_is_told_at_its_place() {
    let text = "{\n  \"id\": \"order\",\n  \"steps\": {\n    \"reserve\": { \"tool\": \"reserve\" },\n    \"ship\": { \"tool\": \"ship\", \"after\": [\"reserv\"], \"onFailure\": \"rserve\" }\n  }\n}";
    let why = text.parse::<WorkflowDocument>().unwrap_err();
    assert_eq!(why.code(), "names");
    let places = why
        .problems()
        .iter()
        .map(|p| (p.at.as_str(), p.line, p.column));
    assert_eq!(
        places.collect::<Vec<_>>(),
        [
            ("/steps/ship/after/0", Some(5), Some(41)),
            ("/steps/ship/onFailure", Some(5), Some(65)),
        ]
    );
    assert!(why.to_string().contains("did you mean reserve?"), "{why}");
}

#[test]
fn what_is_missing_is_known_before_a_run() {
    let document = made(json!({
        "id": "order",
        "steps": {
            "each": { "map": { "tool": "refund" } },
            "first": { "race": { "a": { "run": "writer" }, "b": { "tool": "ask" } } },
            "again": { "loop": "writer", "while": "more", "maxIterations": 2 },
            "paid": { "receive": "payments:settled", "where": "more" }
        }
    }));
    let missing = registry().missing(&document);
    let missing: Vec<_> = missing.iter().map(ToString::to_string).collect();
    assert_eq!(
        missing,
        [
            "agent or workflow writer, for steps first-a, again",
            "tool refund, for step each",
            "input payments:settled, for step paid",
            "function more, for steps again, paid",
        ]
    );
    let why = registry().load(&document).unwrap_err();
    assert_eq!((why.code(), why.problems().len()), ("unheld", 6));
}

#[test]
fn a_document_is_written_as_it_was_read() {
    let text = r#"{"steps":{"b":{"tool":"ask"},"a":{"tool":"ask","after":["b"]}},"id":"x"}"#;
    let document: WorkflowDocument = serde_json::from_str(text).unwrap();
    assert_eq!(serde_json::to_string(&document).unwrap(), text);
    // And is the same one whatever is left out that may be.
    let said = r#"{"id":"x","steps":{"a":{"tool":"ask","after":["b"],"input":{"from":"steps.b.output"}},"b":{"tool":"ask","input":{"from":"input"}}}}"#;
    assert_eq!(document, said.parse().unwrap());
    let loaded = |document| registry().load(document).unwrap().hash().to_owned();
    assert_eq!(loaded(&document), loaded(&said.parse().unwrap()));
}

/// The same functions as a library known by its bytes.
struct Library(&'static str);

impl FunctionLibrary for Library {
    fn address(&self) -> &str {
        self.0
    }

    fn names(&self) -> Vec<String> {
        vec!["more".into()]
    }

    fn call(&self, _: &str, args: &[Value]) -> Result<Option<Value>, String> {
        Ok(Some(json!(args[0]["iteration"] == 1)))
    }
}

#[test]
fn a_hash_covers_what_the_names_stand_for() {
    let document = made(json!({
        "id": "again",
        "steps": { "again": { "loop": "writer", "while": "more", "maxIterations": 2 } }
    }));
    let writer =
        |prompt: &str| Registry::new().director(Agent::new("writer").system_prompt(prompt));
    let more = |turn: Turn<Value>| turn.iteration < 2;
    let hash = |registry: Registry| registry.load(&document).unwrap().hash().to_owned();
    let hashes = [
        hash(writer("Write.").function("more", "1", more)),
        hash(writer("Write.").function("more", "2", more)),
        hash(writer("Write well.").function("more", "1", more)),
        hash(writer("Write.").library(Library("sha256-aa"))),
        hash(writer("Write.").library(Library("sha256-bb"))),
    ];
    for (n, one) in hashes.iter().enumerate() {
        assert!(!hashes[..n].contains(one), "{hashes:?}");
    }
}

#[test]
fn a_function_that_refuses_fails_its_step() {
    #[allow(clippy::needless_pass_by_value, reason = "a document's function owns")]
    fn whole(text: String) -> Result<i64, std::num::ParseIntError> {
        text.parse()
    }
    let document = made(json!({ "id": "x", "steps": { "n": { "compute": "whole" } } }));
    let loaded = Registry::new().function("whole", "1", whole);
    let loaded = loaded.load(&document).unwrap();
    let run = TestRun::start(loaded.clone(), "7");
    assert_eq!(run.output::<Value>().unwrap(), json!({ "n": 7 }));
    let why = TestRun::start(loaded, "seven").output::<Value>();
    let why = why.unwrap_err();
    assert_eq!(why.code(), Some("compute-function"));
    assert_eq!(why.message, "step n: invalid digit found in string");
}

#[test]
fn a_function_told_the_wrong_thing_fails_its_step() {
    let document = made(json!({ "id": "x", "steps": { "loud": { "compute": "loud" } } }));
    let registry = Registry::new().function("loud", "1", |text: String| text.to_uppercase());
    let run = TestRun::start(registry.load(&document).unwrap(), 7);
    let why = run.output::<Value>().unwrap_err();
    assert_eq!(why.code(), Some("compute-function"));
    assert!(why.message.contains("what loud is given"), "{why:?}");
    println!("{}", why.message);
}

#[test]
fn names_are_checked_like_the_rest() {
    let why = refused(r#"{ "id": "order", "steps": { "a": { "tool": "reserv" } } }"#);
    let said = "workflow order: step a: names the tool reserv, which is not known here; known: ask, reserve, ship; did you mean reserve? (line 1, column 44)";
    assert_eq!(why, said);
    assert_eq!(registry().names(NeedKind::Tool), ["ask", "reserve", "ship"]);
}

/// The gates of the first and the second change of a run's version.
const FIRST: &str = "workflow-changed-1";
const SECOND: &str = "workflow-changed-2";

/// A run of `first` that waits for an answer, then a process that holds
/// `now` alone, and the answer.
async fn moved(now: LoadedDocument) -> (LocalRuntime, corbits_core::Run) {
    moved_to(LocalRuntime::builder().director(now)).await
}

async fn moved_to(now: LocalRuntimeBuilder) -> (LocalRuntime, corbits_core::Run) {
    let stores = Stores::in_memory();
    let old = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    let run = old
        .start(&load("ship"), json!({ "sku": "lamp" }))
        .await
        .unwrap();
    let id = run.id().to_string();
    assert_eq!(run.settled().await.unwrap().gates.len(), 1);
    old.shutdown().await;

    let new = now.stores(stores).build().unwrap();
    let run = new.open(&id).await.unwrap();
    let gate = run.settled().await.unwrap().gates[0].clone();
    run.answer(&gate, GateAnswer::content("yes")).await.unwrap();
    (new, run)
}

#[tokio::test]
async fn a_run_that_fits_its_new_document_goes_on() {
    let (_new, run) = moved(load("send")).await;
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    let state = run.state().await.unwrap();
    assert!(state.gates.iter().all(|open| *open.gate.gate_id != *FIRST));
    assert!(state.steps.contains_key("send") && !state.steps.contains_key("ship"));
}

#[tokio::test]
async fn a_run_that_did_a_step_now_gone_waits_for_a_person() {
    let (_new, run) = moved(without("send")).await;
    let parked = run.settled().await.unwrap();
    assert_eq!(*parked.gates[0].gate_id, *FIRST);
    let state = run.state().await.unwrap();
    let request = state.gates[0].gate.request.clone().unwrap();
    let problem = json!({
        "why": "version",
        "stepsNoLongerThere": ["reserve"], "stepsOfAnotherKind": [],
    });
    assert_eq!(request, json!({ "problem": problem }));
    let marked = state.gates[0].gate.parked.clone().unwrap();
    assert_eq!(&*marked.director_hash, without("send").hash());
    assert_eq!(&*marked.went_on_hash, load("ship").hash());
    // The answer that came is kept, and nothing was begun.
    assert!(state.steps["ask"].output.is_some());
    assert!(!state.steps.contains_key("send"));

    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
}

#[tokio::test]
async fn whoever_runs_it_is_told_of_a_parked_run() {
    let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
    let now = LocalRuntime::builder()
        .director(without("send"))
        .on_problem(move |_, why| tell.send(why.to_string()).unwrap_or_default());
    let (_new, run) = moved_to(now).await;
    run.settled().await.unwrap();
    let why = tokio::time::timeout(Duration::from_secs(5), told.recv());
    let why = why.await.unwrap().unwrap();
    assert!(why.contains(FIRST), "{why}");
    assert!(why.contains(load("ship").hash()), "{why}");
    assert!(
        why.contains("the document no longer has reserve, which the run did."),
        "{why}"
    );
}

/// What a deploy would do to a run, asked before and once it is parked.
#[tokio::test]
async fn a_document_says_whether_it_fits_a_run_and_which_steps_do_not() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&load("ship"), json!({ "sku": "lamp" })).await;
    let run = run.unwrap();
    run.settled().await.unwrap();
    let state = run.state().await.unwrap();
    assert_eq!(load("ship").fits(&state), Ok(()));
    assert_eq!(load("send").fits(&state), Ok(()));
    let misfit = without("send").fits(&state).unwrap_err();
    assert_eq!(
        misfit.to_string(),
        "the document no longer has reserve, which the run did"
    );
    let Misfit::Steps { from, gone, .. } = misfit else {
        panic!("{misfit}")
    };
    assert_eq!(
        (&*from, gone),
        (load("ship").hash(), vec!["reserve".into()])
    );
    let taken = without("send").takes_over([load("ship").hash()]);
    assert_eq!(taken.fits(&state), Ok(()));

    // Parked, it fits the version it was under and not the one that asks.
    let (_new, run) = moved(without("send")).await;
    run.settled().await.unwrap();
    let state = run.state().await.unwrap();
    let from_ship =
        |why: Misfit| matches!(why, Misfit::Steps { from, .. } if from == load("ship").hash());
    assert!(without("send").fits(&state).is_err_and(from_ship));
    assert!(without("post").fits(&state).is_err_and(from_ship));
    assert_eq!(load("ship").fits(&state), Ok(()));
    // Let go on under the new steps, it is not judged by them again.
    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    run.output::<String>().await.unwrap();
    let events = run.events().await.unwrap();
    let mut state = RunState::default();
    let (_, before_it_ended) = events.split_last().unwrap();
    for event in before_it_ended {
        reduce(&mut state, event);
    }
    assert_eq!(state.status.status, RunStatus::Running);
    assert_eq!(without("send").fits(&state), Ok(()));
}

#[tokio::test]
async fn a_run_denied_its_new_steps_fails() {
    let (_new, run) = moved(without("send")).await;
    run.settled().await.unwrap();
    run.answer(FIRST, GateAnswer::denied("start it again"))
        .await
        .unwrap();
    let why = run.output::<String>().await.unwrap_err();
    assert_eq!(why.code(), Some(CHANGED));
}

#[tokio::test]
async fn a_parked_run_can_be_cancelled() {
    let (_new, run) = moved(without("send")).await;
    run.settled().await.unwrap();
    run.cancel("enough").await.unwrap();
    assert_eq!(run.ended().await.unwrap().status, RunStatus::Cancelled);
}

#[tokio::test]
async fn a_version_taken_over_is_not_asked_about() {
    let now = without("send").takes_over([load("ship").hash()]);
    let (_new, run) = moved(now).await;
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
}

/// The process stops, and another holds `now` alone.
async fn replaced(old: &LocalRuntime, stores: &Stores, now: LoadedDocument) -> LocalRuntime {
    old.shutdown().await;
    let new = LocalRuntime::builder().stores(stores.clone()).director(now);
    new.build().unwrap()
}

/// A run of `ship` that is parked by `send`.
async fn parked(stores: &Stores) -> (LocalRuntime, String) {
    let old = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    let run = old
        .start(&load("ship"), json!({ "sku": "lamp" }))
        .await
        .unwrap();
    let id = run.id().to_string();
    let asked = run.settled().await.unwrap().gates[0].clone();
    let new = replaced(&old, stores, without("send")).await;
    let run = new.open(&id).await.unwrap();
    run.answer(&asked, GateAnswer::content("yes"))
        .await
        .unwrap();
    assert_eq!(*run.settled().await.unwrap().gates[0].gate_id, *FIRST);
    (new, id)
}

#[tokio::test]
async fn an_approval_is_of_the_version_it_was_asked_about() {
    let stores = Stores::in_memory();
    let (second, id) = parked(&stores).await;
    let third = replaced(&second, &stores, without("post")).await;
    let run = third.open(&id).await.unwrap();
    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    run.settled().await.unwrap();
    let state = run.state().await.unwrap();
    assert_eq!(*state.gates[0].gate.gate_id, *SECOND);
    let parked = state.gates[0].gate.parked.as_ref().unwrap();
    assert_eq!(&*parked.went_on_hash, load("ship").hash());
    assert_eq!(&*parked.director_hash, without("post").hash());
    assert!(!state.steps.contains_key("post"));
    // Said of the first change, it is no answer to this one.
    let late = run.answer(FIRST, GateAnswer::denied("no")).await;
    assert!(late.is_err());

    run.answer(SECOND, GateAnswer::approved()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
}

#[tokio::test]
async fn a_version_that_fits_frees_a_parked_run() {
    let stores = Stores::in_memory();
    let (second, id) = parked(&stores).await;
    let third = replaced(&second, &stores, load("post")).await;
    let run = third.open(&id).await.unwrap();
    // Whatever comes next will do.
    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    assert!(run.state().await.unwrap().steps.contains_key("post"));
}

/// What a version takes over is no part of its hash.
#[tokio::test]
async fn a_version_that_parked_a_run_frees_it_once_it_takes_it_over() {
    let stores = Stores::in_memory();
    let (second, id) = parked(&stores).await;
    let taking = without("send").takes_over([load("ship").hash()]);
    assert_eq!(taking.hash(), without("send").hash());
    let state = second.open(&id).await.unwrap().state().await.unwrap();
    assert!(without("send").fits(&state).is_err());
    assert_eq!(taking.fits(&state), Ok(()));

    let third = replaced(&second, &stores, taking).await;
    let run = third.open(&id).await.unwrap();
    // Whatever comes next will do, and nobody approves.
    run.send("go on").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    assert!(run.state().await.unwrap().steps.contains_key("send"));
}

#[tokio::test]
async fn a_version_rolled_back_takes_its_run_up_again() {
    let stores = Stores::in_memory();
    let (second, id) = parked(&stores).await;
    let first = replaced(&second, &stores, load("ship")).await;
    let run = first.open(&id).await.unwrap();
    // Whatever comes next will do.
    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    assert!(run.state().await.unwrap().steps.contains_key("ship"));
}

#[tokio::test]
async fn a_runtime_told_of_a_version_takes_up_the_runs_under_it() {
    let stores = Stores::in_memory();
    let first = LocalRuntime::builder().stores(stores.clone()).build();
    let first = first.unwrap();
    let run = first.start(&load("ship"), json!({ "sku": "lamp" })).await;
    let id = run.unwrap().id().to_string();
    let run = first.open(&id).await.unwrap();
    let asked = run.settled().await.unwrap().gates[0].clone();
    first.shutdown().await;

    let second = LocalRuntime::builder().stores(stores).build().unwrap();
    let run = second.open(&id).await.unwrap();
    let answer = GateAnswer::content("yes");
    run.answer(&asked, answer).await.unwrap();
    let why = run.settled().await.unwrap_err();
    assert!(matches!(why, RuntimeError::Unresolved { .. }), "{why}");
    // The older one first: the run would go on under the other.
    let serving = second.serving();
    serving.previous(load("ship")).unwrap();
    serving.director(load("send")).unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    assert!(run.state().await.unwrap().steps.contains_key("ship"));
}

#[tokio::test]
async fn a_run_parked_goes_back_once_the_version_that_parked_it_is_forgotten() {
    let stores = Stores::in_memory();
    let (second, id) = parked(&stores).await;
    let serving = second.serving();
    serving.director(load("ship")).unwrap();
    assert!(serving.forget("order", without("send").hash()));
    let run = second.open(&id).await.unwrap();
    run.answer(FIRST, GateAnswer::approved()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
}

#[tokio::test]
async fn a_runtime_told_of_a_new_version_ends_a_run_under_its_own_until_it_forgets_that() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let serving = runtime.serving();
    for (forgets, step) in [(false, "ship"), (true, "send")] {
        let run = runtime.start(&load("ship"), json!({ "sku": "lamp" }));
        let run = run.await.unwrap();
        let asked = run.settled().await.unwrap().gates[0].clone();
        serving.director(load("send")).unwrap();
        if forgets {
            assert!(serving.forget("order", load("ship").hash()));
        }
        let answer = GateAnswer::content("yes");
        run.answer(&asked, answer).await.unwrap();
        assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
        assert!(run.state().await.unwrap().steps.contains_key(step));
    }
}

/// Each kind of workflow runs the other.
#[tokio::test]
async fn a_document_and_a_function_run_each_other() {
    async fn twice(flow: Flow, sku: String) -> Result<String, Failure> {
        const ORDER: DirectorName<Value, String> = DirectorName::new("inner");
        flow.child(ORDER, &json!({ "sku": sku })).await
    }
    let inner = made(json!({
        "id": "inner",
        "steps": { "reserve": { "tool": "reserve" } },
        "output": { "from": "steps.reserve.output" }
    }));
    let middle = Workflow::new("middle", "1", twice).child(registry().load(&inner).unwrap());
    let outer = made(json!({
        "id": "outer",
        "steps": { "middle": { "run": "middle" } },
        "output": { "from": "steps.middle.output" }
    }));
    let outer = Registry::new().director(middle).load(&outer).unwrap();
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&outer, "lamp").await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "R-lamp");
}

#[tokio::test]
async fn a_version_that_is_held_goes_on_as_it_was() {
    let stores = Stores::in_memory();
    let old = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    let run = old
        .start(&load("ship"), json!({ "sku": "lamp" }))
        .await
        .unwrap();
    let id = run.id().to_string();
    run.settled().await.unwrap();
    old.shutdown().await;
    let new = LocalRuntime::builder()
        .stores(stores)
        .director(load("send"))
        .previous(load("ship"));
    let run = new.build().unwrap().open(&id).await.unwrap();
    let gate = run.settled().await.unwrap().gates[0].clone();
    run.answer(&gate, GateAnswer::content("yes")).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap(), "shipped yes");
    assert!(run.state().await.unwrap().steps.contains_key("ship"));
}

/// A loop whose child ends while the run is held goes on once approved, and
/// one that went back to its own version does by itself.
#[tokio::test]
async fn an_iteration_waits_until_the_run_goes_on() {
    /// Asks someone.
    #[tool]
    fn question(input: String) -> ToolAnswer {
        ToolAnswer::ask(json!(input))
    }
    let child = Registry::new().tool(question::tool()).load(&made(json!({
        "id": "child",
        "steps": { "question": { "tool": "question" } },
        "output": { "from": "steps.question.output" }
    })));
    let child = child.unwrap();
    // The other step has a name of its version, so the first one's is gone.
    let parent = |version: &str| {
        let document = made(json!({
            "id": "parent",
            "steps": {
                "again": { "loop": "child", "while": "more", "maxIterations": 3 },
                format!("mark{version}"): { "compute": "mark" }
            }
        }));
        let registry = Registry::new().director(child.clone());
        let more = |turn: Turn<Value>| turn.iteration < 2;
        registry
            .function("more", version, more)
            .function("mark", "1", |mark: String| mark)
            .load(&document)
            .unwrap()
    };
    let stores = Stores::in_memory();
    let old = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    let run = old.start(&parent("1"), "first").await.unwrap();
    let id = run.id().to_string();
    let first = gate(&run, None).await;
    old.shutdown().await;

    let new = LocalRuntime::builder()
        .stores(stores.clone())
        .director(parent("2"));
    let new = new.build().unwrap();
    let run = new.open(&id).await.unwrap();
    run.answer(&first, GateAnswer::content("second"))
        .await
        .unwrap();
    let parked = gate(&run, Some(&first)).await;
    assert_eq!(*parked.gate_id, *FIRST);
    assert_eq!(run.state().await.unwrap().children.len(), 1);
    run.answer(&parked, GateAnswer::approved()).await.unwrap();
    let next = gate(&run, Some(&parked)).await;
    assert_ne!(*next.gate_id, *FIRST);
    run.answer(&next, GateAnswer::content("third"))
        .await
        .unwrap();
    let output: Value = run.output().await.unwrap();
    assert_eq!(output["again"]["iterations"], 2);
    assert_eq!(output["again"]["output"], "third");
}

/// The first open gate that is not `last`, a child's included.
async fn gate(run: &corbits_core::Run, last: Option<&OpenGate>) -> OpenGate {
    for _ in 0..500 {
        if let Some(gate) = run.report().await.unwrap().gates.first() {
            let same =
                |last: &OpenGate| (&last.run_id, &last.gate_id) == (&gate.run_id, &gate.gate_id);
            if !last.is_some_and(same) {
                return gate.clone();
            }
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("no gate opened")
}

#[tokio::test]
async fn an_agent_of_a_document_is_asked() {
    let document = made(json!({ "id": "x", "steps": { "say": { "run": "writer" } } }));
    let loaded = Registry::new()
        .director(Agent::new("writer"))
        .load(&document)
        .unwrap();
    let model = Scripted::new(["Hello."]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime.start(&loaded, "Hi").await.unwrap();
    assert_eq!(
        run.output::<Value>().await.unwrap(),
        json!({ "say": "Hello." })
    );
}

fn notes(registry: &Registry, document: Value) -> Vec<String> {
    let notes = registry.notes(&made(document));
    let told = notes.iter().map(|note| format!("{} {}", note.code, note));
    told.collect()
}

#[test]
fn a_step_that_is_skipped_with_another_is_noted() {
    let steps = |after: Value| {
        json!({ "id": "x", "steps": {
            "wrap": { "tool": "reserve" },
            "gift": { "tool": "ask", "after": ["wrap"], "when": { "from": "input.gift" } },
            "ship": { "tool": "ship", "after": after, "input": { "from": "input" } }
        } })
    };
    let told = notes(&registry(), steps(json!(["gift"])));
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(
        told[0].starts_with("skipped-with step ship: is skipped when gift is (gift has a when)")
    );
    assert!(
        told[0].contains(r#""after": ["wrap", "gift"]"#),
        "{}",
        told[0]
    );
    // What it says to write is right.
    assert!(notes(&registry(), steps(json!(["wrap", "gift"]))).is_empty());
    let loaded = registry()
        .load(&made(steps(json!(["wrap", "gift"]))))
        .unwrap();
    let mut run = TestRun::start(loaded, json!({ "sku": "a", "gift": false }));
    run.tool_replies(reserve::TOOL, "R".into());
    assert_eq!(run.tool_calls().len(), 1, "ship runs");
}

#[test]
fn a_step_skipped_for_what_it_reads_too_is_told_both() {
    let read = |from: Value| {
        json!({ "id": "x", "steps": {
            "wrap": { "tool": "reserve" },
            "gift": { "tool": "ask", "after": ["wrap"], "when": { "from": "input.gift" } },
            "card": { "tool": "ask", "after": ["wrap"], "when": { "from": "input.card" } },
            "ship": { "tool": "ship", "after": ["gift"], "input": from }
        } })
    };
    let told = notes(&registry(), read(json!({ "from": "steps.card.output" })));
    let both = "it reads steps.card.output too, and card may be skipped (card has a when): read it inside firstOf";
    assert!(told[0].contains(both), "{told:?}");
    let or = json!({ "firstOf": [{ "from": "steps.card.output" }, { "literal": "" }] });
    let told = notes(&registry(), read(or));
    assert!(!told[0].contains("firstOf"), "{told:?}");
}

#[test]
fn what_may_be_meant_is_told_from_a_mistake() {
    let document = made(json!({ "id": "x", "steps": {
        "gift": { "tool": "ask", "input": { "literal": "?" }, "when": { "from": "input.gift" } },
        "ship": { "tool": "ship", "after": ["gift"], "input": { "object": { "input": { "literal": 1 } } } }
    } }));
    let told = registry().notes(&document);
    let hints: Vec<_> = told
        .iter()
        .map(|note| (note.code, note.is_hint()))
        .collect();
    assert!(hints.contains(&("skipped-with", true)), "{told:?}");
    assert!(hints.contains(&("input-shape", false)), "{told:?}");
}

#[test]
fn an_input_that_cannot_fit_is_noted() {
    let given = json!({ "id": "x", "steps": { "reserve": {
        "tool": "reserve", "input": { "object": { "skus": { "literal": 1 } } }
    } } });
    let told = notes(&registry(), given);
    assert_eq!(
        told,
        [
            "input-shape step reserve: tool reserve needs sku, which its input has not (at /steps/reserve/input)",
            "input-shape step reserve: tool reserve takes no skus; it takes sku; did you mean sku? (at /steps/reserve/input/object/skus)",
        ]
    );
    let given = json!({ "id": "x", "steps": { "reserve": {
        "tool": "reserve", "input": { "object": { "sku": { "literal": 1 } } }
    } } });
    let told = notes(&registry(), given);
    assert!(told[0].contains("takes a string here, not 1"), "{told:?}");
}

#[test]
fn an_answer_no_function_gives_is_noted() {
    let registry = Registry::new().function("count", "1", |text: String| text.len());
    let told = notes(
        &registry,
        json!({ "id": "x", "steps": { "n": { "compute": "count" } },
            "output": { "from": "steps.n.output.many" } }),
    );
    assert!(told[0].starts_with("shape its output: steps.n.output.many cannot resolve"));
}

#[test]
fn a_refusal_names_the_step_that_is_the_cause() {
    let why = refused(
        r#"{ "id": "x", "steps": {
            "ask": { "tool": "ask", "when": { "from": "input.big" } },
            "sure": { "tool": "ask" },
            "pay": { "tool": "ship", "after": ["ask"] },
            "end": { "tool": "ship", "input": { "firstOf": [{ "from": "steps.pay.output" }, { "from": "steps.sure.output" }] } }
        }, "output": { "from": "steps.pay.output" } }"#,
    );
    assert!(why.contains("pay reads ask, and ask has a when"), "{why}");
}

#[test]
fn two_revisions_are_told_apart() {
    let mut steps = json!({
        "id": "order",
        "steps": {
            "reserve": { "tool": "reserve", "retry": { "attempts": 2, "backoffMs": 5 } },
            "tell": { "tool": "ask", "after": ["reserve"] },
        },
    });
    let old = made(steps.clone());
    let changes = old.changes(&document("ship"));
    let told: Vec<_> = changes.iter().map(ToString::to_string).collect();
    assert_eq!(
        told,
        [
            "the document changed: output",
            "step reserve changed: retry",
            "step tell removed",
            "step ask added",
            "step ship added",
        ]
    );
    // A default that is written out is no change.
    steps["steps"]["tell"]["input"] = json!({ "from": "steps.reserve.output" });
    assert!(old.changes(&made(steps)).is_empty());
}

#[test]
fn a_drawing_holds_any_name() {
    let drawn = made(json!({ "id": "x", "steps": {
        "end": { "tool": "say \"hi\"", "onFailure": "x-1" },
        "x-1": { "wait": { "forMs": 5 } }
    } }));
    assert_eq!(
        drawn.to_mermaid(),
        "flowchart LR\n  n0[\"end: tool say #quot;hi#quot;\"]\n  n0 -. fails .-> n1\n  n1[\"x-1: wait\"]\n"
    );
}

/// What an answer says goes on in the log as it was written, whatever the
/// order of its keys.
#[tokio::test]
async fn an_answer_keeps_its_order() {
    let stores = Stores::in_memory();
    let builder = LocalRuntime::builder().stores(stores);
    let runtime = builder.build().unwrap();
    let document = made(json!({ "id": "x", "steps": { "ask": { "tool": "ask" } } }));
    let loaded = registry().load(&document).unwrap();
    let run = runtime.start(&loaded, "a").await.unwrap();
    let gate = run.settled().await.unwrap().gates[0].clone();
    let said: corbits_core::event::shapes::ResultContent =
        serde_json::from_value(json!([{ "type": "text", "text": "yes" }])).unwrap();
    run.answer(&gate, GateAnswer::content(said)).await.unwrap();
    run.output::<Value>().await.unwrap();
    let output = run.state().await.unwrap().steps["ask"].output.clone();
    let output = output.unwrap().reference;
    assert_eq!(output, r#"json:[{"type":"text","text":"yes"}]"#);
}

#[test]
fn what_the_format_refuses_is_refused() {
    let step = |step: Value| {
        let read = WorkflowDocument::from_json(json!({ "id": "x", "steps": { "a": step } }));
        read.map_or_else(|why| why.code(), |_| "")
    };
    let cases = [
        (json!({ "tool": "t", "retry": { "attempts": 2 } }), "field"),
        (json!({ "wait": { "forMs": 1, "unit": "s" } }), "field"),
        (json!({ "map": { "tool": "t", "after": [] } }), "placement"),
        (
            json!({ "race": { "a": { "tool": "t", "after": [] }, "b": { "tool": "u" } } }),
            "placement",
        ),
        (json!({ "send": "pat", "subject": "" }), ""),
    ];
    for (one, code) in cases {
        assert_eq!(step(one.clone()), code, "{one}");
    }
}

#[test]
fn nothing_is_noted_of_a_document_that_means_what_it_says() {
    let kept = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/documents");
    let mut read = 0;
    for file in std::fs::read_dir(kept).unwrap() {
        let text = std::fs::read_to_string(file.unwrap().path()).unwrap();
        let document: WorkflowDocument = text.parse().unwrap();
        assert_eq!(document.notes(), [], "{}", document.id());
        read += 1;
    }
    assert_eq!(read, 6);
}
