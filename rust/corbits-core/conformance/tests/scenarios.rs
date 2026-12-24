//! Every executor scenario of `conformance/scenarios/`, run on this crate's
//! executor.

mod support;

use corbits_core_conformance::observe;
use serde_json::json;
use support::scenario::{run, scenarios};

#[tokio::test(start_paused = true)]
async fn the_executor_keeps_every_scenario() {
    let mut strayed = Vec::new();
    let scenarios = scenarios();
    assert!(!scenarios.is_empty());
    for (name, scenario) in scenarios {
        match run(&scenario).await {
            Ok(answer) => support::assert_valid(&answer.events),
            Err(problems) => strayed.push(format!("{name}: {problems}")),
        }
    }
    assert!(strayed.is_empty(), "{}", strayed.join("\n"));
}

/// A run executor a holds with a call that hangs, and that b then holds with
/// another: both are at work when the world ends.
fn taken_over() -> serde_json::Value {
    let issue = |id: &str| {
        let call = json!({ "id": id, "name": "echo", "arguments": {} });
        json!({ "type": "issue", "port": "tools", "op": "run", "intentId": id,
            "input": { "call": call, "grants": [] } })
    };
    json!({
        "clock": "2026-11-24T10:00:00.000Z",
        "log": [{
            "seq": 1, "kind": "run.started", "actor": { "executorId": "node", "lease": 1 },
            "data": { "directorRef": "demo", "trigger": { "type": "manual", "payload": null } },
        }],
        "director": { "ref": "demo", "hash": "h1", "decisions": [
            { "cause": { "type": "started" }, "commands": [issue("i1")] },
            { "cause": { "type": "outcome" }, "commands": [issue("i2")] },
        ] },
        "executors": { "a": {}, "b": {} },
        "calls": { "i1": { "hang": true }, "i2": { "hang": true } },
        "steps": [{ "run": "a" }, { "expire": true }, { "run": "b" }],
    })
}

#[tokio::test(start_paused = true)]
async fn a_world_with_two_executors_is_observed_the_same_every_time() {
    let first = json!(observe(taken_over()).await.unwrap());
    let release = |executor: &str| json!({ "executor": executor, "unfinished": true });
    assert_eq!(first["releases"], json!([release("a"), release("b")]));
    for _ in 0..20 {
        assert_eq!(json!(observe(taken_over()).await.unwrap()), first);
    }
}
