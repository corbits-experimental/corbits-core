//! Calling a port for an intent (§4.4): the input hydrated from the run's
//! state and the envelopes the executor holds, and the answer as its
//! outcome records it.

use std::sync::{Arc, PoisonError};

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::batch::{Draft, Rejection};
use super::guard::{brief, caught_async};
use super::kept::{Envelopes, Sealed};
use super::ExecutorOptions;
use crate::event::{Call, Event, Failure, Id, Intent, Issued, Op, Payload, PortResult};
use crate::hydrate::{hydrate, redact, Redacted, SealedEnvelope};
use crate::modules::{Module, Shape};
use crate::ports::driven::{Bytes, DrivenPort, ModuleAdapter, PortContext};
use crate::state::RunState;
use crate::tool::Tool;
use crate::workflow::{not_carried_undo, undo_tool_of_call};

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
    /// What the director that decides the run carries.
    pub tools: &'a [Tool],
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
        context.carried = self.tools.to_vec();
        if let Some(tool) = self.lost_undo(intent_id, state) {
            let why = not_carried_undo(&tool);
            return (Made::Answered(PortResult::Err(why)), context);
        }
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

    /// The tool that would take back what this call of a workflow's step does,
    /// when nobody has it: the step is then better not made.
    fn lost_undo(&self, intent_id: &Id, state: &RunState) -> Option<String> {
        if !self.options.only_carried {
            return None;
        }
        let tool = undo_tool_of_call(state, intent_id)?;
        let mut carried = self.tools.iter();
        (!carried.any(|held| held.definition().name == tool)).then_some(tool)
    }

    fn kernel(&self, issued: &Issued, state: &RunState) -> Made {
        let op = issued.op();
        let input = match hydrate(state, issued, |hash| self.envelope(hash)) {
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
            None => {
                let port = op.port();
                let remedy = format!("give the builder one by `.{port}(..)`");
                Made::Answered(unserved(&format!("{port}: {remedy}")))
            }
        }
    }

    /// The envelope sealed under `hash`, when it is held here.
    fn envelope(&self, hash: &str) -> Option<String> {
        let mut envelopes = (self.envelopes.lock()).unwrap_or_else(PoisonError::into_inner);
        let held = envelopes.get(&hash.to_string());
        held.map(|sealed| sealed.envelope.clone())
    }

    fn module(&self, name: &str, op: &str, input: &Value) -> Made {
        let module = self.modules.iter().find(|held| held.spec().name() == name);
        let declared = module.and_then(|held| held.spec().ops().get(op));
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
                let held = self
                    .modules
                    .iter()
                    .find(|held| held.spec().name() == module.as_str());
                let op = held.and_then(|held| held.spec().ops().get(op.as_str()));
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
/// effect landed. Once `halt` is cancelled the run is another's to go on
/// with: the answer is dropped, no bytes of it are put into the run and no
/// envelope of it is kept.
pub(super) async fn call(
    intent: Event,
    made: Made,
    context: PortContext,
    signal: CancellationToken,
    halt: CancellationToken,
) -> Draft {
    if let Made::Answered(result) = made {
        return outcome(&intent, &result);
    }
    if signal.is_cancelled() {
        return aborted(&intent);
    }
    let bytes = context.bytes.clone();
    let context = PortContext {
        signal: signal.clone(),
        ..context
    };
    let panicked = |panic| Err(Failure::new("port-error", panic));
    let answered = match made {
        Made::Answered(_) => unreachable!("answered above"),
        Made::Kernel {
            port,
            op,
            input,
            envelopes,
        } => {
            let answered = caught_async(|| port.call(op, input, context)).await;
            // An envelope no outcome names would never be delivered, only held.
            if halt.is_cancelled() {
                return aborted(&intent);
            }
            let answered = answered.unwrap_or_else(panicked);
            answered.map(|output| keep(&intent.run_id, op, output, &envelopes))
        }
        Made::Module {
            adapter,
            op,
            input,
            output: shape,
        } => {
            let answered = caught_async(|| adapter.call(&op, input, context)).await;
            let answered = answered.unwrap_or_else(panicked);
            answered.and_then(|output| checked(&intent, &shape, output))
        }
    };
    let result = match answered {
        Ok(output) => tokio::select! {
            biased;
            () = halt.cancelled() => return aborted(&intent),
            put = bytes.put_handed(output) => put,
        },
        failed => failed,
    };
    // A call the run's end cut short did not fail by itself.
    let result = result.map_err(|failure| {
        if signal.is_cancelled() && failure.code() == Some("port-error") {
            Failure {
                code: Some("aborted".into()),
                ..failure
            }
        } else {
            failure
        }
    });
    outcome(&intent, &result.into())
}

/// The output as the log records it. A sealed envelope is kept beside the
/// log and never in it, until it is delivered.
fn keep(run_id: &Id, op: Op, output: Value, envelopes: &Envelopes) -> Value {
    let Redacted { output, sealed } = redact(op, output);
    let mut envelopes = envelopes.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(SealedEnvelope { hash, envelope }) = sealed {
        let run_id = run_id.clone();
        envelopes.insert(hash, Sealed { run_id, envelope });
    }
    if op == Op::IsolationDeliver {
        if let Some(hash) = output["envelopeHash"].as_str() {
            envelopes.remove(&hash.to_string());
        }
    }
    output
}

fn checked(intent: &Event, shape: &Shape, output: Value) -> Result<Value, Failure> {
    let issues = shape.issues(&output);
    if issues.is_empty() {
        return Ok(output);
    }
    Err(unrecordable_output(intent, &issues.join("; ")))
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
        format!(
            "{op} answered an output the protocol cannot record: {}",
            brief(issues)
        ),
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
