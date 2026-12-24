//! The language-neutral fixtures, read in place, the
//! executor scenarios, and runs of the demo agent. Each test binary uses
//! part of it.
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use corbits_core::event::Event;
use corbits_core::state::{reduce, RunState};
use corbits_core::transition::validate_transition;
use corbits_core_conformance::{conformance_dir, RunGiven};

use serde::Deserialize;
use serde_json::Value;

pub mod agent;
pub mod demo;
pub mod scenario;
pub mod wander;

fn conformance(path: &str) -> PathBuf {
    conformance_dir().join(path)
}

/// Each non-blank line of a JSON Lines file, read as `T`.
fn jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Vec<T> {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

/// The names of the golden logs, sorted.
pub fn golden_names() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(conformance("golden"))
        .expect("the golden logs are in the repository")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
        .map(|path| path.file_stem().unwrap().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// A golden log's events, as JSON.
pub fn golden_log(name: &str) -> Vec<Value> {
    jsonl(&conformance(&format!("golden/{name}.jsonl")))
}

/// Every golden log, by name.
pub fn golden_logs() -> Vec<(String, Vec<Value>)> {
    golden_names()
        .into_iter()
        .map(|name| {
            let log = golden_log(&name);
            (name, log)
        })
        .collect()
}

/// A line of `states/<log>.jsonl`: the state after the event at `seq`.
#[derive(Deserialize)]
pub struct GoldenState {
    pub seq: u64,
    pub state: Value,
}

pub fn golden_states(name: &str) -> Vec<GoldenState> {
    jsonl(&conformance(&format!("states/{name}.jsonl")))
}

/// A line of a pure-function vector file: what the function
/// is given, and what it answers, or `{ "refused": { "code" } }`.
#[derive(Deserialize)]
pub struct Vector {
    pub name: String,
    pub rules: Vec<String>,
    pub given: Value,
    pub answer: Value,
}

/// The rows of a vector file, by its path under the conformance directory.
pub fn vectors(file: &str) -> Vec<Vector> {
    jsonl(&conformance(file))
}

/// A refused answer with `code`.
pub fn refused(code: &str) -> Value {
    serde_json::json!({ "refused": { "code": code } })
}

/// The rows of `file` whose answer `judge` does not give, each named with
/// what it answered: the one runner of every vector file.
pub fn wrong_answers(file: &str, judge: impl Fn(&Value) -> Value) -> Vec<String> {
    vectors(file)
        .into_iter()
        .filter_map(|row| {
            let got = judge(&row.given);
            (got != row.answer).then(|| format!("{}: {got}", row.name))
        })
        .collect()
}

/// A transition row's events whole: the golden prefix its `given` names,
/// then its own.
pub fn transition_events(given: &Value) -> Vec<Value> {
    let run: RunGiven = serde_json::from_value(given.clone()).unwrap();
    run.values().unwrap()
}

/// Every event is a legal transition from the state before it.
pub fn assert_valid(log: &[Event]) {
    let mut state = RunState::default();
    for event in log {
        validate_transition(&state, event)
            .unwrap_or_else(|refusal| panic!("seq {}: {}", event.seq, refusal.message));
        reduce(&mut state, event);
    }
}

/// `golden/parent-child.jsonl` with the run in pool `lab` and its child in
/// pool `device`: no fixture places a run in a pool.
pub fn pooled_parent_child() -> Vec<Value> {
    let mut log = golden_log("parent-child");
    for event in &mut log {
        let pool = match event["kind"].as_str() {
            Some("run.started") => "lab",
            Some("child.spawned") => "device",
            _ => continue,
        };
        event["data"]["pool"] = Value::String(pool.into());
    }
    log
}
