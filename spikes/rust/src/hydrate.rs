//! What a port is sent for an intent and what of its answer the log records
//! (§4.4): the input is made whole from the run's state and the envelopes
//! held beside the log, and a sealed envelope never enters it.

use std::collections::HashMap;
use std::hash::BuildHasher;

use serde_json::{json, Value};

use crate::event::shapes::{ContentBlock, Role, Turn};
use crate::event::{Failure, Issued};
use crate::ports::driven::InferenceInput;
use crate::state::RunState;

/// The input of an issued call, against any state folded through its
/// intent.
///
/// # Panics
///
/// Never: a protocol shape is always JSON.
pub fn hydrate<S: BuildHasher>(
    state: &RunState,
    issued: &Issued,
    envelopes: &HashMap<String, String, S>,
) -> Result<Value, Failure> {
    Ok(match issued {
        Issued::InferenceComplete(issued) => {
            let held = usize::try_from(issued.conversation.unwrap_or(0)).unwrap_or(usize::MAX);
            let history = (state.conversation.iter())
                .take(held)
                .map(|entry| entry.turn.clone());
            let turns = history
                .chain(issued.turns.iter().flatten().cloned())
                .collect();
            let input = InferenceInput {
                source: issued.source.clone(),
                turns: merge_user_turns(turns),
                tools: issued.tools.clone(),
                options: issued.options.clone(),
            };
            serde_json::to_value(input).expect("a protocol shape is always JSON")
        }
        Issued::IsolationDeliver(deliver) => {
            let Some(envelope) = envelopes.get(&deliver.envelope_hash) else {
                return Err(Failure {
                    retryable: Some(true),
                    ..Failure::new(
                        "envelope-lost",
                        format!(
                            "envelope {} is not held here: the process that sealed it is gone; seal again",
                            deliver.envelope_hash
                        ),
                    )
                });
            };
            json!({ "sidecarId": deliver.sidecar_id, "envelope": envelope, "name": deliver.name })
        }
        issued => issued.to_json(),
    })
}

/// Consecutive user turns are sent as one, its `tool_result` blocks first.
fn merge_user_turns(turns: Vec<Turn>) -> Vec<Turn> {
    let mut merged: Vec<Turn> = Vec::with_capacity(turns.len());
    for turn in turns {
        match merged.last_mut() {
            Some(last) if last.role == Role::User && turn.role == Role::User => {
                last.content.extend(turn.content);
                last.content
                    .sort_by_key(|block| !matches!(block, ContentBlock::ToolResult { .. }));
            }
            _ => merged.push(turn),
        }
    }
    merged
}

/// An op's output as the log records it, and the envelope a seal answered
/// by its hash, which is kept beside the log.
pub fn redact(op: &str, mut output: Value) -> (Value, Option<(String, String)>) {
    if op != "secrets.seal" {
        return (output, None);
    }
    let envelope = (output.as_object_mut()).and_then(|fields| fields.remove("envelope"));
    let hash = output.get("envelopeHash").and_then(Value::as_str);
    let held = match (hash, envelope) {
        (Some(hash), Some(Value::String(envelope))) => Some((hash.to_string(), envelope)),
        _ => None,
    };
    (output, held)
}
