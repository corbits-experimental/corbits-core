//! What a port is sent for an intent and what of its answer the log records
//! (§4.4): the input is made whole from the run's state and the envelopes
//! held beside the log, and a sealed envelope never enters it.

use std::borrow::Cow;

use serde::Serialize;
use serde_json::Value;

use crate::event::shapes::{
    ContentBlock, InferenceOptions, InferenceSourceRef, Role, ToolDefinition, Turn,
};
use crate::event::{Failure, Issued, Op};
use crate::json::to_json;
use crate::ports::driven::DeliverInput;
use crate::state::RunState;

/// `InferenceInput` over what the state and the intent hold, so that a
/// conversation is copied once, into the input.
#[derive(Serialize)]
struct Whole<'a> {
    source: &'a InferenceSourceRef,
    turns: Vec<Cow<'a, Turn>>,
    tools: &'a [ToolDefinition],
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<&'a InferenceOptions>,
}

/// The input of an issued call, against any state folded through its
/// intent. `envelope` answers the sealed envelope held under a hash, asked
/// only for a delivery; the call fails `envelope-lost` when none is.
pub fn hydrate(
    state: &RunState,
    issued: &Issued,
    envelope: impl FnOnce(&str) -> Option<String>,
) -> Result<Value, Failure> {
    Ok(match issued {
        Issued::InferenceComplete(issued) => {
            let held = usize::try_from(issued.conversation.unwrap_or(0)).unwrap_or(usize::MAX);
            let history = state.conversation.iter().take(held);
            let turns = (history.map(|entry| &entry.turn)).chain(issued.turns.iter().flatten());
            to_json(&Whole {
                source: &issued.source,
                turns: merge_user_turns(turns),
                tools: &issued.tools,
                options: issued.options.as_ref(),
            })
        }
        Issued::IsolationDeliver(deliver) => {
            let hash = &deliver.envelope_hash;
            let Some(envelope) = envelope(hash) else {
                let message = format!(
                    "envelope {hash} is not held here: the process that sealed it is gone; seal again"
                );
                return Err(Failure {
                    retryable: Some(true),
                    ..Failure::new("envelope-lost", message)
                });
            };
            let input = DeliverInput {
                sidecar_id: deliver.sidecar_id.clone(),
                envelope,
                name: deliver.name.clone(),
            };
            to_json(&input)
        }
        issued => issued.to_json(),
    })
}

/// Consecutive user turns are sent as one, its `tool_result` blocks first.
fn merge_user_turns<'a>(turns: impl Iterator<Item = &'a Turn>) -> Vec<Cow<'a, Turn>> {
    let mut merged: Vec<Cow<'a, Turn>> = Vec::new();
    for turn in turns {
        match merged.last_mut() {
            Some(last) if last.role == Role::User && turn.role == Role::User => {
                last.to_mut().content.extend(turn.content.iter().cloned());
            }
            _ => merged.push(Cow::Borrowed(turn)),
        }
    }
    // Sorted once each is whole: a run may be sent any number of messages
    // before its model is asked again. A turn that is still borrowed is one
    // of its own, sent as it is.
    for turn in &mut merged {
        if let Cow::Owned(turn) = turn {
            (turn.content).sort_by_key(|block| !matches!(block, ContentBlock::ToolResult { .. }));
        }
    }
    merged
}

/// An envelope a seal answered, which is kept beside the log under its hash
/// until it is delivered.
#[derive(Clone, PartialEq, Eq)]
pub struct SealedEnvelope {
    /// What the log names the envelope by.
    pub hash: String,
    /// The sealed credential itself, which the log never holds.
    pub envelope: String,
}

/// The envelope is left out: what is printed may be kept.
impl std::fmt::Debug for SealedEnvelope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SealedEnvelope")
            .field("hash", &self.hash)
            .finish_non_exhaustive()
    }
}

/// An op's output as the log records it, and what of it the log must not
/// hold.
#[derive(Clone, Debug, PartialEq)]
pub struct Redacted {
    /// The output to record.
    pub output: Value,
    /// The envelope taken out of it: only a seal's answer has one.
    pub sealed: Option<SealedEnvelope>,
}

/// Takes the envelope out of what `secrets.seal` answered, leaving its hash
/// and nothing else; any other op's output is recorded as it is.
pub fn redact(op: Op, mut output: Value) -> Redacted {
    if op != Op::SecretsSeal {
        return Redacted {
            output,
            sealed: None,
        };
    }
    let mut take = |key: &str| {
        output
            .as_object_mut()
            .and_then(|fields| fields.shift_remove(key))
    };
    let (hash, envelope) = (take("envelopeHash"), take("envelope"));
    let sealed = match (&hash, envelope) {
        (Some(Value::String(hash)), Some(Value::String(envelope))) => Some(SealedEnvelope {
            hash: hash.clone(),
            envelope,
        }),
        _ => None,
    };
    let output = crate::json::object([("envelopeHash", hash)]);
    Redacted { output, sealed }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn user_turns_in_a_row_are_one_with_its_results_first() {
        let turn = |role: &str, content: Value| -> Turn {
            let turn =
                json!({ "role": role, "at": "2026-01-01T00:00:00.000Z", "content": content });
            serde_json::from_value(turn).unwrap()
        };
        let text = |text: &str| json!({ "type": "text", "text": text });
        let result = |id: &str| json!({ "type": "tool_result", "callId": id, "content": [] });
        let turns = [
            turn("user", json!([text("alone"), result("0")])),
            turn("assistant", json!([text("a")])),
            turn("user", json!([text("b"), result("1")])),
            turn("user", json!([text("c")])),
            turn("user", json!([result("2"), text("d")])),
        ];
        let merged = to_json(&merge_user_turns(turns.iter()));
        let last = json!([result("1"), result("2"), text("b"), text("c"), text("d")]);
        assert_eq!(merged[0]["content"], json!([text("alone"), result("0")]));
        assert_eq!(merged[2]["content"], last);
        assert_eq!(merged.as_array().unwrap().len(), 3);
    }

    #[test]
    fn a_seal_is_recorded_as_its_hash_alone() {
        let answer = json!({ "envelope": "secret", "envelopeHash": "h", "keyVersion": 2 });
        let Redacted { output, sealed } = redact(Op::SecretsSeal, answer.clone());
        assert_eq!(output, json!({ "envelopeHash": "h" }));
        let sealed = sealed.unwrap();
        assert_eq!((&*sealed.hash, &*sealed.envelope), ("h", "secret"));
        assert!(!format!("{sealed:?}").contains("secret"));
        // One without a hash is refused where it is recorded, and tells no secret there.
        let nameless = redact(Op::SecretsSeal, json!({ "envelope": "secret" }));
        assert_eq!(nameless.output, json!({}));
        assert_eq!(redact(Op::ToolsRun, answer.clone()).output, answer);
    }
}
