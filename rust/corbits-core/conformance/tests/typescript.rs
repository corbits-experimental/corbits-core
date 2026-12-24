//! The TypeScript reference reads the same logs as this crate and must reach
//! the same verdicts and states, event by event. These tests run `bun` on
//! `ts/check.ts`, so they need bun and the repository's installed packages:
//! `cargo test -- --ignored`.

mod support;

use std::path::{Path, PathBuf};
use std::process::Command;

use corbits_core::event::{parse_event, Event};
use corbits_core::state::{reduce, RunState};
use corbits_core::transition::validate_transition;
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

/// Both read `logs` alike, event by event.
fn agree(set: &str, logs: &[(String, Vec<Value>)]) {
    let theirs = reference(&write_logs(set, logs));
    assert_eq!(theirs.len(), logs.len(), "a verdict for every log");
    for ((name, lines), theirs) in logs.iter().zip(theirs) {
        let mine = read(lines);
        assert_eq!(mine.refused, theirs.refused, "{name}");
        for (i, (mine, theirs)) in mine.states.iter().zip(&theirs.states).enumerate() {
            assert_eq!(mine, theirs, "{name}: the state after event {}", i + 1);
        }
        assert_eq!(mine.states.len(), theirs.states.len(), "{name}");
    }
}

/// Both take every event of `logs`, and fold it alike.
fn accept(set: &str, logs: &[(String, Vec<Value>)]) {
    for (name, lines) in logs {
        assert_eq!(read(lines).refused, None, "{name}");
    }
    agree(set, logs);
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
    accept("golden", &support::golden_logs());
}

#[test]
#[ignore = "needs bun"]
fn the_reference_folds_a_run_in_a_pool_as_this_crate_does() {
    accept(
        "pools",
        &[("pooled-parent-child".into(), support::pooled_parent_child())],
    );
}

#[test]
#[ignore = "needs bun"]
fn the_reference_judges_every_transition_case_as_this_crate_does() {
    agree("transitions", &transition_logs());
}

#[tokio::test(start_paused = true)]
#[ignore = "needs bun"]
async fn the_reference_accepts_and_folds_the_logs_this_executor_writes() {
    let mut logs = vec![(
        "demo".to_string(),
        as_lines(&support::demo::completes().await),
    )];
    let mut strayed = Vec::new();
    for (name, scenario) in support::scenario::scenarios() {
        match support::scenario::run(&scenario).await {
            Ok(answer) => logs.push((name, as_lines(&answer.events))),
            Err(problems) => strayed.push(format!("{name}: {problems}")),
        }
    }
    assert!(strayed.is_empty(), "{}", strayed.join("\n"));
    accept("executor", &logs);
}

#[test]
#[ignore = "needs bun"]
fn the_reference_accepts_and_folds_the_logs_workflows_write() {
    use support::wander;
    let lived = wander::seeds(150).map(|seed| (format!("seed {seed}"), Some(wander::log(seed))));
    let died = wander::seeds(50).map(|seed| (format!("dead {seed}"), wander::dies(seed)));
    let logs: Vec<_> = (lived.chain(died))
        .filter_map(|(name, log)| Some((name, as_lines(&log?))))
        .collect();
    let drafted = as_lines(&support::wander::drafted());
    accept("drafted", &[("drafted".into(), drafted)]);
    let mut kinds: Vec<_> = (logs.iter().flat_map(|(_, log)| log))
        .map(|event| event["kind"].as_str().unwrap().to_string())
        .collect();
    kinds.sort();
    kinds.dedup();
    for kind in [
        "cancel.propagated",
        "child.cancelRequested",
        "child.spawned",
        "gate.cleared",
        "signal.abandoned",
        "step.attemptScheduled",
        "step.failed",
        "timer.cleared",
    ] {
        assert!(
            kinds.iter().any(|seen| seen == kind),
            "no {kind} in {kinds:?}"
        );
    }
    for some in logs.chunks(100) {
        accept("workflows", some);
    }
}

/// Runs a script that starts the TypeScript hub and a worker of it.
fn agrees_with_the_hub(script: &str) {
    let output = Command::new("bun")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg(script)
        .output()
        .expect("bun runs the script");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
#[ignore = "needs bun"]
fn the_worker_runs_a_run_of_the_typescript_hub_to_completion() {
    agrees_with_the_hub("ts/hub-interop.ts");
}

/// A document saved while the worker works runs at once, and a run of the
/// revision it replaced ends under that one.
#[test]
#[ignore = "needs bun"]
fn the_worker_learns_workflows_while_it_works() {
    agrees_with_the_hub("ts/hub-documents.ts");
}

/// Runs a script that asks the testee what this crate makes of a document.
fn runs_with_the_testee(script: &str) {
    let output = Command::new("bun")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([script, env!("CARGO_BIN_EXE_testee")])
        .output()
        .expect("bun runs the script");
    let stdout = String::from_utf8_lossy(&output.stdout);
    println!("{stdout}");
    assert!(
        output.status.success(),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

/// Workflow documents made at random: one hash, one set that is refused, and
/// each decision of a run the same to the byte.
#[test]
#[ignore = "needs bun"]
fn the_reference_makes_the_same_of_a_workflow_document() {
    runs_with_the_testee("ts/documents.ts");
}

/// The documents of the examples, one of them written in TypeScript too.
#[test]
#[ignore = "needs bun"]
fn the_reference_has_one_hash_for_what_the_builder_makes() {
    runs_with_the_testee("ts/example-documents.ts");
}
