mod support;

use std::sync::Arc;

use async_trait::async_trait;
use corbits_core::event::shapes::TokenUsage;
use corbits_core::event::{Event, Failure, Op};
use corbits_core::ports::driven::{DrivenPort, PortContext};
use serde_json::{json, Value};
use support::agent::{EchoTools, ScriptedModel};

use corbits_core::state::{fold, RunStatus};

fn kinds(log: &[Event]) -> Vec<String> {
    log.iter().map(|e| e.payload.kind().into_owned()).collect()
}

#[tokio::test]
async fn the_agent_calls_the_model_and_the_tool_and_replies() {
    let log = support::demo::completes().await;
    support::assert_valid(&log);
    assert_eq!(
        kinds(&log),
        [
            "run.started",
            "director.resolved",
            "turn.appended",
            "intent.inference.complete",
            "outcome.inference.complete",
            "turn.appended",
            "intent.tools.run",
            "outcome.tools.run",
            "turn.appended",
            "intent.inference.complete",
            "outcome.inference.complete",
            "turn.appended",
            "run.completed",
        ]
    );
    let state = fold(&log, None);
    assert_eq!(state.status.status, RunStatus::Completed);
    assert_eq!(
        state.status.output.as_ref().unwrap().reference,
        "text:The tool said: hello"
    );
    assert_eq!(state.conversation.len(), 4);
}

/// How many calls of `op` the log holds, one never opened while another was
/// unanswered.
fn calls_in_turn(log: &[Event], op: &str) -> usize {
    let mut open = 0;
    let mut made = 0;
    for kind in kinds(log) {
        if kind == format!("intent.{op}") {
            open += 1;
            made += 1;
        } else if kind == format!("outcome.{op}") {
            open -= 1;
        }
        assert!(open <= 1, "two calls of {op} at once");
    }
    made
}

#[tokio::test]
async fn a_message_that_comes_while_the_tool_runs_is_asked_with_its_result() {
    let log = support::demo::interrupted("tools", Arc::new(EchoTools)).await;
    support::assert_valid(&log);
    assert!(kinds(&log).contains(&"input.message".into()));
    assert_eq!(calls_in_turn(&log, "inference.complete"), 2);
    assert_eq!(fold(&log, None).status.status, RunStatus::Completed);
}

#[tokio::test]
async fn a_message_that_comes_while_the_model_answers_is_answered_too() {
    let log = support::demo::interrupted("inference", Arc::new(ScriptedModel)).await;
    support::assert_valid(&log);
    assert!(kinds(&log).contains(&"input.message".into()));
    // The model's first answer calls the tool, so its next one has seen it.
    assert_eq!(calls_in_turn(&log, "inference.complete"), 2);

    let log = support::demo::interrupted("inference", Arc::new(Replies)).await;
    support::assert_valid(&log);
    assert_eq!(calls_in_turn(&log, "inference.complete"), 2);
    let state = fold(&log, None);
    // The two user turns, sent as one, and its first reply.
    assert_eq!(
        state.status.output.as_ref().unwrap().reference,
        "text:said 2"
    );
}

/// A model that calls no tool, and says how many turns it was asked with.
struct Replies;

#[async_trait]
impl DrivenPort for Replies {
    async fn call(&self, _: Op, input: Value, _: PortContext) -> Result<Value, Failure> {
        let turns = input["turns"].as_array().unwrap().len();
        Ok(json!({
            "turn": {
                "role": "assistant", "at": "2026-11-24T10:00:00.000Z",
                "content": [{ "type": "text", "text": format!("said {turns}") }],
            },
            "usage": TokenUsage::default(),
            "stopReason": "end",
        }))
    }
}
