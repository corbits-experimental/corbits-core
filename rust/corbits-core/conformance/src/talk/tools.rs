//! The tools port, as a runtime serves it to a director that carries tools.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::outcome::Outcome;
use corbits_core::event::{parse_event, Failure, Id, Op};
use corbits_core::ports::driven::{DrivenPorts, PortContext};
use corbits_core::state::fold;
use corbits_core::tool::port_of;
use corbits_core::{Shaped, Tool, ToolAnswer, ToolUse};

#[derive(Deserialize, Shaped)]
struct Said {
    text: String,
}

#[derive(Deserialize, Shaped)]
struct Asked {
    n: u32,
}

#[derive(Deserialize, Shaped)]
struct Nothing {}

fn failing(name: &'static str, why: Failure) -> Tool {
    let run = move |Nothing {}| {
        let why = why.clone();
        async move { Err::<(), _>(why) }
    };
    Tool::new(name, "Fails.", run)
}

fn tools() -> Vec<Tool> {
    let echo = |said: Said| async move { Ok::<_, Failure>(said.text) };
    let ask = |Asked { n }| async move { Ok::<_, Failure>(ToolAnswer::ask(json!({ "n": n }))) };
    let wait = |Nothing {}, used: ToolUse| async move {
        used.context.signal.cancelled().await;
        Err::<(), _>(Failure::new("aborted", "stopped"))
    };
    let busy = Failure::new("busy", "come back").with_retry_after(Duration::from_secs(30));
    let gone = Failure::new("sold-out", "sold out").with_retryable(false);
    vec![
        Tool::new("echo", "Says it back.", echo),
        Tool::new("ask", "Asks a person.", ask),
        failing("failed", Failure::new("failed", "none left")),
        failing("gone", gone),
        failing("busy", busy),
        Tool::new("wait", "Waits until it is stopped.", wait),
    ]
}

pub(super) fn fixture() -> Value {
    let run = |id: &str, name: &str, arguments: Value| {
        json!({
            "call": { "id": id, "name": name, "arguments": arguments },
            "grants": [],
        })
    };
    json!({
        "known": run("c1", "echo", json!({ "text": "hi" })),
        "failing": run("c2", "failed", json!({})),
        "notAgain": run("c6", "gone", json!({})),
        "sayingWhen": run("c7", "busy", json!({})),
        "pending": {
            "input": run("c3", "ask", json!({ "n": 3 })),
            "pending": { "request": { "n": 3 } },
        },
        "badArgument": {
            "input": run("c4", "echo", json!({ "text": 1 })),
            "content": "arguments for echo: text must be a string (was 1)",
        },
        "hanging": run("c5", "wait", json!({})),
    })
}

/// Of a run that has just started, as every call is of some run.
fn context(signal: CancellationToken) -> PortContext {
    let started = json!({
        "v": 1, "runId": "run-1", "seq": 1, "id": "e1", "at": "2026-01-01T00:00:00.000Z",
        "actor": { "executorId": "testee", "lease": 1 }, "kind": "run.started",
        "data": { "directorRef": "testee", "trigger": { "type": "manual", "payload": null } },
    });
    let state = fold(&[parse_event(started).expect("an event")], None);
    let intent = Id::new("i1").expect("an id");
    let mut context = PortContext::of(&state, intent).expect("the run has started");
    context.signal = signal;
    context
}

pub(super) async fn call(operation: &str, with: Value, signal: CancellationToken) -> Outcome {
    let Some(op) = Op::ALL.iter().find(|op| op.name() == operation) else {
        return Outcome::Unsupported(format!("no operation {operation}"));
    };
    let ports = DrivenPorts::default().tools(port_of(tools()));
    let port = ports.get("tools").expect("it was just given");
    Outcome::Answer(match port.call(*op, with, context(signal)).await {
        Ok(output) => json!({ "ok": true, "output": output }),
        Err(why) => json!({ "ok": false, "error": why }),
    })
}
