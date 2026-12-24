//! One atomic batch (§2.2, §5): a cause's event and what the director
//! decided on it, each judged against the state with those before it.

use std::sync::Arc;

use serde_json::{json, Value};

use super::guard::{brief, briefest, caught};
use super::{Executor, ExecutorError};
use crate::blobs::bytes::listing_bytes;
use crate::blobs::spill::too_large;
use crate::commands::check_written;
use crate::director::{Command, Director};
use crate::event::kind::{classify, KindOf};
use crate::event::{
    event_issues, parse_event, parse_new_event, Event, Failure, Id, NewEvent, NewInput, Payload,
    FORMAT,
};
use crate::json::object;
use crate::modules::{reduce_with, Module};
use crate::node::unserved::refused_input;
use crate::state::RunState;
use crate::transition::validate_transition;

/// Fills an event's envelope, and knows how it is folded.
pub(super) struct Envelope<'a> {
    pub executor: &'a Executor,
    pub run_id: Id,
    pub lease: u64,
    pub modules: Vec<Arc<dyn Module>>,
}

pub(super) fn scoped(modules: &[Arc<dyn Module>]) -> Vec<&dyn Module> {
    modules.iter().map(AsRef::as_ref).collect()
}

/// Folds an event, whose module's code may fail or panic.
pub(super) fn fold_event(
    state: &mut RunState,
    modules: &[&dyn Module],
    event: &Event,
) -> Result<(), ExecutorError> {
    let source = match caught(|| reduce_with(state, modules, event)) {
        Ok(Ok(())) => return Ok(()),
        Ok(Err(error)) => error.into(),
        Err(panic) => panic.into(),
    };
    Err(ExecutorError::Module {
        run_id: event.run_id.clone(),
        seq: event.seq,
        source,
    })
}

/// An event before its envelope.
#[derive(Clone, Debug, Default)]
pub(super) struct Draft {
    pub kind: String,
    /// As it is decided on: every value in its place.
    pub data: Value,
    /// As it is appended, when that is not the same: an input's spilled
    /// values stay where the inbox had them.
    pub stored: Option<Value>,
    pub blobs: Option<Value>,
    pub causation_id: Option<Id>,
}

impl Draft {
    pub fn new(kind: impl Into<String>, data: Value) -> Self {
        Self {
            kind: kind.into(),
            data,
            ..Self::default()
        }
    }

    pub fn caused_by(self, id: &Id) -> Self {
        Self {
            causation_id: Some(id.clone()),
            ..self
        }
    }
}

/// Why an event is none the log can take.
#[derive(Clone, Debug)]
pub(super) enum Rejection {
    Malformed(String),
    TooLarge(String),
    /// The transition rule it breaks.
    Illegal(Failure),
}

impl Rejection {
    pub fn message(&self) -> &str {
        match self {
            Rejection::Malformed(message) | Rejection::TooLarge(message) => message,
            Rejection::Illegal(failure) => &failure.message,
        }
    }

    /// The failure to record, a malformed event's under `malformed`.
    fn failure(self, malformed: &str) -> Failure {
        match self {
            Rejection::Malformed(message) => Failure::new(malformed, message),
            Rejection::TooLarge(message) => Failure::new("too-large", message),
            Rejection::Illegal(failure) => failure,
        }
    }
}

/// What was added of an event the executor itself makes.
fn owned(kind: &str, added: Result<Event, Rejection>) -> Result<Event, ExecutorError> {
    added.map_err(|rejection| ExecutorError::OwnEvent {
        kind: kind.into(),
        message: rejection.message().into(),
    })
}

struct Staged {
    fresh: NewEvent,
    /// The event again, when a port is called for it.
    intent: Option<Event>,
    /// The state through an intent, once more than it was folded in.
    through: Option<RunState>,
}

pub(super) struct Batch<'a> {
    base: &'a RunState,
    envelope: &'a Envelope<'a>,
    staged: Vec<Staged>,
    /// The state through what is staged, once anything is.
    folded: Option<RunState>,
}

/// A batch ready to append.
pub(super) struct Ready {
    pub events: Vec<NewEvent>,
    /// Each intent of it, with the state through it when that is not
    /// `after`.
    pub intents: Vec<(Event, Option<RunState>)>,
    /// The state once it is appended.
    pub after: RunState,
}

impl<'a> Batch<'a> {
    pub fn new(base: &'a RunState, envelope: &'a Envelope<'a>) -> Self {
        Self {
            base,
            envelope,
            staged: Vec::new(),
            folded: None,
        }
    }

    pub fn state(&self) -> &RunState {
        self.folded.as_ref().unwrap_or(self.base)
    }

    /// The batch to append, or `None` when nothing was staged.
    pub fn ready(self) -> Option<Ready> {
        let after = self.folded?;
        let mut events = Vec::with_capacity(self.staged.len());
        let mut intents = Vec::new();
        for staged in self.staged {
            events.push(staged.fresh);
            intents.extend(staged.intent.map(|intent| (intent, staged.through)));
        }
        Some(Ready {
            events,
            intents,
            after,
        })
    }

    /// Stages an event the state so far allows, or says why it does not.
    pub fn add(&mut self, draft: Draft) -> Result<Result<Event, Rejection>, ExecutorError> {
        let Envelope {
            executor,
            run_id,
            lease,
            ..
        } = self.envelope;
        let options = &executor.options;
        let actor = json!({ "executorId": options.executor_id, "lease": lease });
        let (data, inline) = match draft.stored {
            Some(stored) => (stored, Some(draft.data)),
            None => (draft.data, None),
        };
        let mut whole = listing_bytes(object([
            ("v", Some(json!(FORMAT))),
            ("runId", Some(json!(run_id))),
            ("id", Some(json!(executor.mint()))),
            ("actor", Some(actor)),
            ("at", Some(json!((options.clock)()))),
            ("kind", Some(json!(draft.kind))),
            ("data", Some(data)),
            ("causationId", draft.causation_id.map(|id| json!(id))),
            ("blobs", draft.blobs),
        ]));
        let stored = inline.map(|inline| {
            let stored = whole.clone();
            whole["data"] = inline;
            stored
        });
        whole["seq"] = json!(self.state().head + 1);
        let Ok(event) = parse_event(whole.clone()) else {
            let issues = event_issues(&whole).join("; ");
            return Ok(Err(Rejection::Malformed(issues)));
        };
        if let Some(why) = too_large(&whole, options.blobs.as_ref().map(|_| 0), 0) {
            return Ok(Err(Rejection::TooLarge(why)));
        }
        if let Err(refusal) = validate_transition(self.state(), &event) {
            return Ok(Err(Rejection::Illegal(refusal.failure())));
        }
        let fresh = match stored.map(parse_new_event) {
            None => event.event.clone(),
            Some(Ok(fresh)) => fresh,
            Some(Err(error)) => return Ok(Err(Rejection::Malformed(error.to_string()))),
        };
        self.fold(&event)?;
        let is_intent = matches!(event.payload, Payload::Intent(_));
        self.staged.push(Staged {
            fresh,
            intent: is_intent.then(|| event.clone()),
            through: None,
        });
        Ok(Ok(event))
    }

    /// Folds the event staged next. A port is called with the state through
    /// its own intent, so that one is kept before more is folded in.
    fn fold(&mut self, event: &Event) -> Result<(), ExecutorError> {
        let mut state = self.folded.take().unwrap_or_else(|| self.base.clone());
        if let Some(last) = self.staged.last_mut() {
            if last.intent.is_some() && last.through.is_none() {
                last.through = Some(state.clone());
            }
        }
        fold_event(&mut state, &scoped(&self.envelope.modules), event)?;
        self.folded = Some(state);
        Ok(())
    }

    /// Adds an event the executor itself makes, which is always legal.
    pub fn must(&mut self, draft: Draft) -> Result<Event, ExecutorError> {
        let kind = draft.kind.clone();
        owned(&kind, self.add(draft)?)
    }

    /// The input as the run takes it, or an `input.refused` in its place.
    pub fn stage_input(
        &mut self,
        input: &NewInput,
        filled: &Value,
    ) -> Result<Option<Event>, ExecutorError> {
        let taken = match input_problem(&self.envelope.modules, filled, self.state()) {
            Some(failure) => Err(failure),
            None => {
                let draft = Draft {
                    kind: input.kind().into(),
                    data: filled["data"].clone(),
                    stored: Some(input.data().clone()),
                    blobs: input.as_value().get("blobs").cloned(),
                    causation_id: None,
                };
                self.add(draft)?
                    .map_err(|rejection| rejection.failure("invalid-request"))
            }
        };
        match taken {
            Ok(event) => Ok(Some(event)),
            Err(failure) => {
                let refused = |message: String| {
                    let failure = Failure {
                        message,
                        ..failure.clone()
                    };
                    let mut refused = refused_input(input, &failure);
                    Draft::new("input.refused", refused["data"].take())
                };
                // The record names the input's id and kind whole, which may
                // be nearly as long as an event.
                let added = self.add(refused(brief(&failure.message)))?;
                if matches!(added, Err(Rejection::TooLarge(_))) {
                    self.must(refused(briefest(&failure.message)))?;
                } else {
                    owned("input.refused", added)?;
                }
                Ok(None)
            }
        }
    }

    /// Stages what the commands ask for, all of it or, with the failure to
    /// record, none.
    pub fn apply(
        &mut self,
        director: &dyn Director,
        commands: &[Command],
        cause_id: &Id,
    ) -> Result<Option<Failure>, ExecutorError> {
        let commands: Vec<Value> = commands.iter().map(Command::to_json).collect();
        let modules = scoped(&self.envelope.modules);
        if let Err(why) = check_written(&commands, director.director_ref(), &modules) {
            return Ok(Some(Failure::new("invalid-commands", why.to_string())));
        }
        if commands.is_empty() {
            return Ok(None);
        }
        let mark = (self.staged.len(), self.folded.clone());
        for command in &commands {
            let draft = self.draft(command, cause_id);
            let Err(rejection) = self.add(draft)? else {
                continue;
            };
            self.staged.truncate(mark.0);
            self.folded = mark.1;
            let rejection = match rejection {
                Rejection::Malformed(issues) if command["type"] == "issue" => {
                    let text = |key: &str| command[key].as_str().unwrap_or_default();
                    Rejection::Malformed(format!(
                        "issue of {}.{}: {}",
                        text("port"),
                        text("op"),
                        issues.replace("data.input.", "input.")
                    ))
                }
                other => other,
            };
            return Ok(Some(rejection.failure("invalid-commands")));
        }
        Ok(None)
    }

    fn draft(&self, command: &Value, cause_id: &Id) -> Draft {
        let field = |key: &str| command.get(key).cloned();
        let text = |key: &str| command[key].as_str().unwrap_or_default();
        let intent_id = || {
            let minted = || json!(self.envelope.executor.mint());
            Some(field("intentId").unwrap_or_else(minted))
        };
        let draft = match text("type") {
            // An intent names no cause: its batch says what it follows.
            "issue" => {
                let data = object([("intentId", intent_id()), ("input", field("input"))]);
                return Draft::new(format!("intent.{}.{}", text("port"), text("op")), data);
            }
            "module" if text("kind").starts_with("intent.") => {
                let data = object([
                    ("intentId", intent_id()),
                    ("key", field("key")),
                    ("input", field("data")),
                ]);
                return Draft::new(text("kind"), data);
            }
            "module" => Draft::new(text("kind"), object([("data", field("data"))])),
            "complete" => Draft::new("run.completed", object([("output", field("output"))])),
            "fail" => Draft::new("run.failed", object([("error", field("error"))])),
            _ => {
                let event = &command["event"];
                let kind = event["kind"].as_str().unwrap_or_default();
                Draft::new(kind, event["data"].clone())
            }
        };
        draft.caused_by(cause_id)
    }
}

/// The first refusal of §3.6's order that needs no transition rule: the run
/// has ended, an `input.refused` pushed, a module input the director's
/// modules do not take.
fn input_problem(modules: &[Arc<dyn Module>], input: &Value, state: &RunState) -> Option<Failure> {
    let kind = input["kind"].as_str().unwrap_or_default();
    if state.is_terminal() {
        let run_id = state.status.run_id.as_deref().unwrap_or_default();
        return Some(Failure::new("run-ended", format!("run {run_id} has ended")));
    }
    if kind == "input.refused" {
        let message = "input.refused is the executor's record, never pushed";
        return Some(Failure::new("invalid-request", message));
    }
    let KindOf::Module { module, name, .. } = classify(kind) else {
        return None;
    };
    let Some(held) = modules.iter().find(|held| held.spec().name() == module) else {
        let message = format!("{kind}: the run declares no module {module}");
        return Some(Failure::new("unknown-module", message));
    };
    let Some(shape) = held.spec().inputs().get(name) else {
        let message = format!("{module} has no input {name}");
        return Some(Failure::new("invalid-input", message));
    };
    let issues = shape.issues(&input["data"]["data"]);
    (!issues.is_empty())
        .then(|| Failure::new("invalid-input", format!("{kind}: {}", issues.join("; "))))
}
