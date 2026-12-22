//! Calling a port for an intent (§4.4): the input hydrated from the run's
//! state and the envelopes the executor holds, and the answer as its
//! outcome records it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::batch::{Draft, Rejection};
use super::ExecutorOptions;
use crate::event::{Call, Event, Failure, Intent, Issued, Op, Payload, PortResult};
use crate::hydrate::{hydrate, redact};
use crate::modules::{Module, Shape};
use crate::ports::driven::{Bytes, DrivenPort, ModuleAdapter, PortContext};
use crate::ports::PortError;
use crate::state::RunState;

type Envelopes = Arc<Mutex<HashMap<String, String>>>;

/// What an intent comes to: a call to make, or an answer without one.
pub(super) enum Made {
    Answered(PortResult<Value>),
    Kernel {
        port: Arc<dyn DrivenPort>,
        op: Op,
        input: Value,
        envelopes: Envelopes,
    },
    Module {
        adapter: Arc<dyn ModuleAdapter>,
        op: String,
        input: Value,
        output: Shape,
    },
}

/// What calls are made with.
pub(super) struct Callers<'a> {
    pub options: &'a ExecutorOptions,
    pub envelopes: &'a Envelopes,
    pub modules: &'a [Arc<dyn Module>],
}

/// What an `intent.*` event asks.
pub(super) fn asked(intent: &Event) -> &Intent {
    match &intent.payload {
        Payload::Intent(asked) => asked,
        _ => unreachable!("only an intent is called"),
    }
}

impl Callers<'_> {
    /// The call of an intent and its context, against any state folded
    /// through it.
    pub fn make(&self, intent: &Event, state: &RunState) -> (Made, PortContext) {
        let Intent { intent_id, call } = asked(intent);
        let mut context = PortContext::of(state, intent_id.clone())
            .expect("a run that issued an intent has started");
        // Each call's own, so what one hands is never another's.
        context.bytes = Bytes::of(self.options.blobs.clone(), &context.run_id);
        let made = match call {
            Call::Kernel(issued) => self.kernel(issued, state),
            Call::Module {
                module,
                op,
                key,
                input,
            } => {
                let own = || format!("{}/{intent_id}", context.run_id);
                context.key = Some(key.as_ref().map_or_else(own, ToString::to_string));
                self.module(module, op, input)
            }
        };
        (made, context)
    }

    fn kernel(&self, issued: &Issued, state: &RunState) -> Made {
        let op = issued.op();
        let hydrated = {
            let envelopes = self.envelopes.lock().expect("never poisoned");
            hydrate(state, issued, &envelopes)
        };
        let input = match hydrated {
            Ok(input) => input,
            Err(failure) => return Made::Answered(PortResult::Err(failure)),
        };
        match self.options.driven.get(op.port()) {
            Some(port) => Made::Kernel {
                port,
                op,
                input,
                envelopes: self.envelopes.clone(),
            },
            None if op == Op::ToolsList => Made::Answered(PortResult::Ok(json!({ "tools": [] }))),
            None => Made::Answered(unserved(op.port())),
        }
    }

    fn module(&self, name: &str, op: &str, input: &Value) -> Made {
        let module = self.modules.iter().find(|held| held.spec().name == name);
        let declared = module.and_then(|held| held.spec().ops.get(op));
        let adapter = self.options.modules.get(name).filter(|a| a.serves(op));
        match (adapter, declared) {
            (Some(adapter), Some(declared)) => Made::Module {
                adapter: adapter.clone(),
                op: op.into(),
                input: input.clone(),
                output: declared.output.clone(),
            },
            _ => Made::Answered(unserved(&format!("{name}:{op}"))),
        }
    }

    /// Whether recovery may make the call again.
    pub fn idempotent(&self, call: &Call) -> bool {
        match call {
            Call::Kernel(issued) => issued.op().idempotent(),
            Call::Module { module, op, .. } => {
                let held = self.modules.iter().find(|held| held.spec().name == *module);
                let op = held.and_then(|held| held.spec().ops.get(op));
                op.is_some_and(|op| op.idempotent)
            }
        }
    }
}

fn unserved(port: &str) -> PortResult<Value> {
    PortResult::Err(Failure::new("port-error", format!("no adapter for {port}")))
}

/// Makes a call and reads its answer as the intent's outcome. An answer is
/// waited for even once `signal` is cancelled: the port says whether the
/// effect landed. Whoever halts drops this instead of waiting.
pub(super) async fn call(
    intent: Event,
    made: Made,
    context: PortContext,
    signal: CancellationToken,
) -> Draft {
    if let Made::Answered(result) = made {
        return outcome(&intent, &result);
    }
    if signal.is_cancelled() {
        return aborted(&intent);
    }
    let bytes = context.bytes.clone();
    let answered = match made {
        Made::Answered(_) => unreachable!("answered above"),
        Made::Kernel {
            port,
            op,
            input,
            envelopes,
        } => {
            let answered = port.call(op, input, context, signal.clone()).await;
            answered.map(|result| result.map(|output| keep(op, output, &envelopes)))
        }
        Made::Module {
            adapter,
            op,
            input,
            output: shape,
        } => {
            let answered = adapter.call(&op, input, context, signal.clone()).await;
            answered.map(|result| checked(&intent, &shape, result))
        }
    };
    let result = match answered {
        Ok(PortResult::Ok(output)) => match bytes.put_handed(output) {
            Ok(output) => PortResult::Ok(output),
            Err(failure) => PortResult::Err(failure),
        },
        Ok(failed) => failed,
        Err(PortError(message)) => {
            let code = if signal.is_cancelled() {
                "aborted"
            } else {
                "port-error"
            };
            PortResult::Err(Failure::new(code, message))
        }
    };
    outcome(&intent, &result)
}

/// The output as the log records it. A sealed envelope is kept beside the
/// log and never in it, until it is delivered.
fn keep(op: Op, output: Value, envelopes: &Envelopes) -> Value {
    let (output, sealed) = redact(op.name(), output);
    let mut envelopes = envelopes.lock().expect("never poisoned");
    if let Some((hash, envelope)) = sealed {
        envelopes.insert(hash, envelope);
    }
    if op == Op::IsolationDeliver {
        if let Some(hash) = output["envelopeHash"].as_str() {
            envelopes.remove(hash);
        }
    }
    output
}

fn checked(intent: &Event, shape: &Shape, result: PortResult<Value>) -> PortResult<Value> {
    let PortResult::Ok(output) = result else {
        return result;
    };
    let issues = shape.issues(&output);
    if issues.is_empty() {
        return PortResult::Ok(output);
    }
    PortResult::Err(unrecordable_output(intent, &issues.join("; ")))
}

fn outcome(intent: &Event, result: &PortResult<Value>) -> Draft {
    let Intent { intent_id, call } = asked(intent);
    let data = json!({ "intentId": intent_id, "result": result });
    Draft::new(format!("outcome.{}", call.name()), data).caused_by(&intent.id)
}

fn unrecordable_output(intent: &Event, issues: &str) -> Failure {
    let op = asked(intent).call.name();
    Failure::new(
        "invalid-output",
        format!("{op} answered an output the protocol cannot record: {issues}"),
    )
}

/// The outcome recorded in place of one the log cannot take.
pub(super) fn unrecordable(intent: &Event, why: &Rejection) -> Draft {
    let failure = match why {
        Rejection::TooLarge(message) => Failure::new("too-large", message.clone()),
        other => unrecordable_output(intent, &other.message().replace("data.result.output.", "")),
    };
    outcome(intent, &PortResult::Err(failure))
}

/// What recovery records for a call that may have landed (§3.5).
pub(super) fn interrupted(intent: &Event) -> Draft {
    let kind = intent.payload.kind();
    let message = format!("{kind} was in flight when its executor stopped");
    let failure = Failure {
        retryable: Some(false),
        ..Failure::new("interrupted", message)
    };
    outcome(intent, &PortResult::Err(failure))
}

pub(super) fn aborted(intent: &Event) -> Draft {
    outcome(intent, &PortResult::Err(Failure::new("aborted", "aborted")))
}
