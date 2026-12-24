//! Documents whose steps are one long chain, read and run on a thread of the
//! size every program has: a stranger may send one, and a stack that
//! overflows ends the process.

use corbits_core::document::{Registry, WorkflowDocument};
use corbits_core::testing::TestRun;
use corbits_core::{json, tool, Failure};
use serde_json::{Map, Value};

/// More than twice what such a thread took in a debug build when the loader
/// called itself from step to step.
const STEPS: usize = 1_000;

/// Does nothing.
#[tool]
fn idle(input: Value) -> Value {
    input
}

/// Steps `s0` to the last, each of which `step` makes from the id of the one
/// before and of the one after it, written last first: a walk from the first
/// that is written goes all the way down.
fn chain(steps: usize, step: impl Fn(Option<String>, Option<String>) -> Value) -> Value {
    let id = |n: usize| format!("s{n}");
    let made = (0..steps).rev().map(|n| {
        let after = (n + 1 < steps).then(|| id(n + 1));
        (id(n), step(n.checked_sub(1).map(id), after))
    });
    json!({ "id": "chain", "steps": made.collect::<Map<_, _>>() })
}

fn reads(before: Option<String>, _: Option<String>) -> Value {
    match before {
        Some(id) => json!({ "tool": "idle", "input": { "from": format!("steps.{id}.output") } }),
        None => json!({ "tool": "idle" }),
    }
}

fn comes_after(before: Option<String>, _: Option<String>) -> Value {
    let input = json!({ "from": "input" });
    match before {
        Some(id) => json!({ "tool": "idle", "input": input, "after": [id] }),
        None => json!({ "tool": "idle", "input": input, "when": { "from": "input.go" } }),
    }
}

fn hands_on(_: Option<String>, after: Option<String>) -> Value {
    let input = json!({ "from": "input" });
    match after {
        Some(id) => json!({ "tool": "idle", "input": input, "onFailure": id }),
        None => json!({ "tool": "idle", "input": input }),
    }
}

/// On a thread of 2 MiB, whatever the test runner's has.
fn on_a_thread(work: impl FnOnce() + Send + 'static) {
    let thread = std::thread::Builder::new().stack_size(2 << 20);
    thread.spawn(work).unwrap().join().unwrap();
}

#[test]
fn a_long_chain_is_read() {
    on_a_thread(|| {
        for shape in [reads, comes_after, hands_on] {
            let document = WorkflowDocument::from_json(chain(STEPS, shape)).unwrap();
            assert_eq!(document.steps().count(), STEPS);
        }
    });
}

#[test]
fn a_long_chain_is_noted_and_refused() {
    on_a_thread(|| {
        let mut document = chain(STEPS, comes_after);
        let last = format!("steps.s{}.output", STEPS - 1);
        document["output"] = json!({ "from": last });
        let read = WorkflowDocument::from_json(document.clone()).unwrap();
        let notes = read.notes();
        assert_eq!(notes.len(), STEPS);
        assert!(notes[STEPS - 1].message.contains("and s0 has a when)"));

        let refused = |document: Value| WorkflowDocument::from_json(document).unwrap_err();
        document["steps"]["other"] = json!({ "tool": "idle", "input": { "from": "input" } });
        let why = refused(document.clone());
        assert_eq!(why.code(), "output-absent");
        assert!(why
            .to_string()
            .contains("s1 comes after s0, and s0 has a when"));

        document["steps"]["s0"]["after"] = json!([format!("s{}", STEPS - 1)]);
        assert_eq!(refused(document).code(), "cycle");
    });
}

/// Two steps before each, so that a walk that goes back from a step as often
/// as it meets it never ends.
#[test]
fn a_ladder_is_noted_in_time() {
    let mut document = chain(200, comes_after);
    for n in 2..200 {
        let two = [format!("s{}", n - 1), format!("s{}", n - 2)];
        document["steps"][format!("s{n}")]["after"] = json!(two);
    }
    document["steps"]["last"] =
        json!({ "tool": "idle", "input": { "from": "input" }, "after": ["mid"] });
    document["steps"]["mid"] = json!({
        "tool": "idle", "input": { "from": "input" }, "after": ["s199"], "when": { "from": "input.go" }
    });
    let read = WorkflowDocument::from_json(document).unwrap();
    assert!(read
        .notes()
        .iter()
        .any(|note| note.at == "/steps/last/after"));
}

#[test]
fn a_failure_that_skips_a_long_chain_is_run() {
    on_a_thread(|| {
        let mut document = chain(600, comes_after);
        document["steps"]["s0"] = json!({ "tool": "idle", "onFailure": "stand-in" });
        document["steps"]["stand-in"] = json!({ "tool": "idle", "input": { "from": "input" } });
        let document = WorkflowDocument::from_json(document).unwrap();
        let loaded = Registry::new().tools([idle::tool()]).load(&document);
        let mut run = TestRun::start(loaded.unwrap(), json!({}));
        run.tool_fails(idle::TOOL, Failure::new("x", "no"));
        run.tool_replies(idle::TOOL, json!("done"));
        assert_eq!(run.output(), Ok(json!({ "stand-in": "done" })));
    });
}
