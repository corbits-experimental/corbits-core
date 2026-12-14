//! The TypeScript reference reads the same logs as this crate and must reach
//! the same verdicts and states, event by event. These tests run `bun` on
//! `ts/check.ts`, so they need bun and the repository's installed packages:
//! `cargo test -- --ignored`.

mod support;

use std::path::{Path, PathBuf};
use std::process::Command;

use interchange::event::{parse_event, Event};
use interchange::state::{reduce, RunState};
use interchange::transition::validate_transition;
use serde_json::Value;

/// What a reader makes of a log: the state after each event it takes, and
/// the seq and code of the first it refuses (`shape` for one that does not
/// parse).
#[derive(Debug, PartialEq)]
struct Reading {
    states: Vec<Value>,
    refused: Option<(Option<u64>, String)>,
}

fn read(lines: &[Value]) -> Reading {
    let mut state = RunState::default();
    let mut states = Vec::new();
    for line in lines {
        let refused = match parse_event(line.clone()) {
            Err(_) => Some("shape".to_string()),
            Ok(event) => match validate_transition(&state, &event) {
                Err(refusal) => Some(refusal.code().to_string()),
                Ok(()) => {
                    reduce(&mut state, &event);
                    None
                }
            },
        };
        if let Some(code) = refused {
            return Reading {
                states,
                refused: Some((line["seq"].as_u64(), code)),
            };
        }
        states.push(serde_json::to_value(&state).unwrap());
    }
    Reading {
        states,
        refused: None,
    }
}

fn write_logs(set: &str, logs: &[(String, Vec<Value>)]) -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join("typescript")
        .join(set);
    std::fs::create_dir_all(&dir).unwrap();
    logs.iter()
        .enumerate()
        .map(|(i, (_, lines))| {
            let path = dir.join(format!("{i}.jsonl"));
            let text: Vec<String> = lines.iter().map(Value::to_string).collect();
            std::fs::write(&path, text.join("\n")).unwrap();
            path
        })
        .collect()
}

/// The reference's reading of each log, as `ts/check.ts` prints it.
fn reference(paths: &[PathBuf]) -> Vec<Reading> {
    let output = Command::new("bun")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg("ts/check.ts")
        .args(paths)
        .output()
        .expect("bun runs ts/check.ts");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| {
            let verdict: Value = serde_json::from_str(line).unwrap();
            let code = verdict["code"].as_str().unwrap_or("shape").to_string();
            Reading {
                states: verdict["states"].as_array().unwrap().clone(),
                refused: (verdict["ok"] == false).then(|| (verdict["seq"].as_u64(), code)),
            }
        })
        .collect()
}

fn agree(set: &str, logs: &[(String, Vec<Value>)]) {
    let theirs = reference(&write_logs(set, logs));
    for ((name, lines), theirs) in logs.iter().zip(theirs) {
        let mine = read(lines);
        assert_eq!(mine.refused, theirs.refused, "{name}");
        for (i, (mine, theirs)) in mine.states.iter().zip(&theirs.states).enumerate() {
            assert_eq!(mine, theirs, "{name}: the state after event {}", i + 1);
        }
        assert_eq!(mine.states.len(), theirs.states.len(), "{name}");
    }
}

fn transition_logs() -> Vec<(String, Vec<Value>)> {
    ["transitions/refused.jsonl", "transitions/accepted.jsonl"]
        .into_iter()
        .flat_map(support::vectors)
        .map(|row| {
            let events = support::transition_events(&row.given);
            (row.name, events)
        })
        .collect()
}

fn as_lines(log: &[Event]) -> Vec<Value> {
    log.iter()
        .map(|event| serde_json::to_value(event).unwrap())
        .collect()
}

#[test]
#[ignore = "needs bun"]
fn the_reference_folds_every_golden_log_as_this_crate_does() {
    agree("golden", &support::golden_logs());
}

#[test]
#[ignore = "needs bun"]
fn the_reference_folds_a_run_in_a_pool_as_this_crate_does() {
    agree(
        "pools",
        &[("pooled-parent-child".into(), support::pooled_parent_child())],
    );
}

#[test]
#[ignore = "needs bun"]
fn the_reference_judges_every_transition_case_as_this_crate_does() {
    agree("transitions", &transition_logs());
}

#[tokio::test]
#[ignore = "needs bun"]
async fn the_reference_accepts_and_folds_the_logs_this_executor_writes() {
    let mut logs = vec![(
        "demo".to_string(),
        as_lines(&support::demo::completes().await),
    )];
    let mut strayed = Vec::new();
    for (name, scenario) in support::scenario::scenarios() {
        let log = match &scenario {
            Ok(scenario) => support::scenario::run(scenario).await,
            Err(problem) => Err(format!("not read: {problem}")),
        };
        match log {
            Ok(log) => logs.push((name, as_lines(&log))),
            Err(problems) => strayed.push(format!("{name}: {problems}")),
        }
    }
    assert!(strayed.is_empty(), "{}", strayed.join("\n"));
    agree("executor", &logs);
}

#[test]
#[ignore = "needs bun"]
fn the_worker_runs_a_run_of_the_typescript_hub_to_completion() {
    let output = Command::new("bun")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg("ts/hub-interop.ts")
        .output()
        .expect("bun runs ts/hub-interop.ts");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
