//! Calling a driven port for an intent (§4.4): the input hydrated from the
//! run's state as of the intent and the envelopes the executor holds, and
//! the answer read, and redacted, as its outcome records it.

use std::collections::HashMap;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::event::port::ToolsListOutput;
use crate::event::shapes::{ContentBlock, Role, Turn};
use crate::event::{Call, Failure, Issued, Op, PortResult, Recorded};
use crate::ports::driven::{DrivenPorts, InferenceInput, PortContext};
use crate::ports::PortError;
use crate::state::RunState;

/// What a port is sent for an intent, or the failure that answers the
/// intent without a call.
pub(super) type Prepared = Result<(Op, Value), Failure>;

/// `hydrateInput`, against `state` folded through the intent.
pub(super) fn prepare(
    state: &RunState,
    call: &Call,
    envelopes: &HashMap<String, String>,
) -> Prepared {
    let issued = match call {
        Call::Kernel(issued) => issued,
        Call::Module { module, .. } => return Err(unserved(module)),
    };
    let input = match issued {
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
    };
    Ok((issued.op(), input))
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

/// A port's answer as its outcome records it, and the envelope a seal
/// answered, which is kept beside the log and never in it.
pub(super) struct Answered {
    pub result: PortResult<Recorded>,
    pub envelope: Option<(String, String)>,
}

impl From<Failure> for Answered {
    fn from(failure: Failure) -> Self {
        Self {
            result: PortResult::Err(failure),
            envelope: None,
        }
    }
}

/// Calls the port `prepared` names, or answers without it: `tools.list`
/// with no tools when no tools port was given, a port not given
/// `port-error`.
pub(super) async fn call(
    ports: &DrivenPorts,
    prepared: Prepared,
    context: PortContext,
    signal: CancellationToken,
) -> Answered {
    let (op, input) = match prepared {
        Ok(prepared) => prepared,
        Err(failure) => return failure.into(),
    };
    let Some(port) = ports.get(op.port()) else {
        if op == Op::ToolsList {
            let none = Recorded::ToolsList(ToolsListOutput { tools: Vec::new() });
            return Answered {
                result: PortResult::Ok(none),
                envelope: None,
            };
        }
        return unserved(op.port()).into();
    };
    // The port is asked first, so one that honours its signal answers
    // `aborted` itself.
    let answer = tokio::select! {
        biased;
        answer = port.call(op, input, context, signal.clone()) => answer,
        () = signal.cancelled() => return aborted().into(),
    };
    match answer {
        Err(PortError(message)) => Failure::new("port-error", message).into(),
        Ok(PortResult::Err(failure)) => failure.into(),
        Ok(PortResult::Ok(output)) => record(op, output),
    }
}

/// `redactOutcome` and `transientOf`, then the output read as its op's.
fn record(op: Op, mut output: Value) -> Answered {
    let envelope = match (op, &mut output) {
        (Op::SecretsSeal, Value::Object(fields)) => {
            let envelope = fields.remove("envelope");
            let hash = fields.get("envelopeHash");
            match (envelope, hash) {
                (Some(Value::String(envelope)), Some(Value::String(hash))) => {
                    Some((hash.clone(), envelope))
                }
                _ => None,
            }
        }
        _ => None,
    };
    match Recorded::from_json(op, output) {
        Ok(recorded) => Answered {
            result: PortResult::Ok(recorded),
            envelope,
        },
        Err(issues) => Failure::new(
            "invalid-output",
            format!("{op} answered an output the protocol cannot record: {issues}"),
        )
        .into(),
    }
}

fn unserved(port: &str) -> Failure {
    Failure::new("port-error", format!("no {port} port was given"))
}

/// What recovery records for a call that may have landed (§3.5).
pub(super) fn interrupted(op: &str) -> Failure {
    Failure {
        retryable: Some(false),
        ..Failure::new(
            "interrupted",
            format!("intent.{op} was in flight when its executor stopped"),
        )
    }
}

pub(super) fn aborted() -> Failure {
    Failure::new("aborted", "aborted")
}
