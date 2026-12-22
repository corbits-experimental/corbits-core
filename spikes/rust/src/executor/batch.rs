//! One atomic batch (§2.2, §5): a cause's event and what the director
//! decided on it, each judged against the state with those before it.

use std::sync::Arc;

use serde_json::{json, Value};

use super::Executor;
use crate::blobs::bytes::listing_bytes;
use crate::blobs::spill::too_large;
use crate::commands::commands_problem;
use crate::director::{Command, Director};
use crate::event::kind::{classify, KindOf};
use crate::event::{
    event_issues, parse_event, parse_new_event, Event, Failure, Id, NewEvent, NewInput, FORMAT,
};
use crate::json::object;
use crate::modules::{reduce_with, Module};
use crate::node::unserved::refused_input;
use crate::state::RunState;
use crate::transition::validate_transition;

/// What the executor broke, or code it was given: never the log's fault.
pub(super) type Broken = String;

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

struct Staged {
    fresh: NewEvent,
    event: Event,
    state: RunState,
}

pub(super) struct Batch<'a> {
    base: RunState,
    envelope: &'a Envelope<'a>,
    staged: Vec<Staged>,
}

/// A batch ready to append.
pub(super) struct Ready {
    pub events: Vec<NewEvent>,
    /// Each intent of it, with the state through it.
    pub intents: Vec<(Event, RunState)>,
    /// The state once it is appended.
    pub after: RunState,
}

impl<'a> Batch<'a> {
    pub fn new(base: RunState, envelope: &'a Envelope<'a>) -> Self {
        Self {
            base,
            envelope,
            staged: Vec::new(),
        }
    }

    pub fn state(&self) -> &RunState {
        self.staged.last().map_or(&self.base, |last| &last.state)
    }

    pub fn ready(self) -> Ready {
        let after = self.state().clone();
        let events = self.staged.iter().map(|s| s.fresh.clone()).collect();
        let intents = (self.staged.into_iter())
            .filter(|s| s.event.payload.kind().starts_with("intent."))
            .map(|s| (s.event, s.state));
        Ready {
            events,
            intents: intents.collect(),
            after,
        }
    }

    pub fn add(&mut self, draft: Draft) -> Result<Result<Event, Rejection>, Broken> {
        let Envelope {
            executor,
            run_id,
            lease,
            modules,
        } = self.envelope;
        let options = &executor.options;
        let actor = json!({ "executorId": options.executor_id, "lease": lease });
        let stored = draft.stored.unwrap_or_else(|| draft.data.clone());
        let fresh = listing_bytes(object([
            ("v", Some(json!(FORMAT))),
            ("runId", Some(json!(run_id))),
            ("id", Some(json!(executor.mint()))),
            ("actor", Some(actor)),
            ("at", Some(json!((options.clock)()))),
            ("kind", Some(json!(draft.kind))),
            ("data", Some(stored)),
            ("causationId", draft.causation_id.map(|id| json!(id))),
            ("blobs", draft.blobs),
        ]));
        let mut whole = fresh.clone();
        whole["data"] = draft.data;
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
        let fresh = parse_new_event(fresh).map_err(|error| error.to_string())?;
        let mut state = self.state().clone();
        reduce_with(&mut state, &scoped(modules), &event)?;
        self.staged.push(Staged {
            fresh,
            event: event.clone(),
            state,
        });
        Ok(Ok(event))
    }

    /// Adds an event the executor itself makes, which is always legal.
    pub fn must(&mut self, draft: Draft) -> Result<Event, Broken> {
        let kind = draft.kind.clone();
        self.add(draft)?
            .map_err(|rejection| format!("{kind} rejected: {}", rejection.message()))
    }

    /// The input as the run takes it, or an `input.refused` in its place.
    pub fn stage_input(
        &mut self,
        input: &NewInput,
        filled: &Value,
    ) -> Result<Option<Event>, Broken> {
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
                let mut refused = refused_input(input, &failure);
                self.must(Draft::new("input.refused", refused["data"].take()))?;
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
    ) -> Result<Option<Failure>, Broken> {
        let mark = self.staged.len();
        let commands: Vec<Value> = commands.iter().map(Command::to_json).collect();
        let modules = scoped(&self.envelope.modules);
        if let Some(why) = commands_problem(&commands, director.director_ref(), &modules) {
            return Ok(Some(Failure::new("invalid-commands", why)));
        }
        for command in &commands {
            let draft = self.draft(command, cause_id);
            let Err(rejection) = self.add(draft)? else {
                continue;
            };
            self.staged.truncate(mark);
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
    let Some(held) = modules.iter().find(|held| held.spec().name == module) else {
        let message = format!("{kind}: the run declares no module {module}");
        return Some(Failure::new("unknown-module", message));
    };
    let Some(shape) = held.spec().inputs.get(name) else {
        let message = format!("{module} has no input {name}");
        return Some(Failure::new("invalid-input", message));
    };
    let issues = shape.issues(&input["data"]["data"]);
    (!issues.is_empty())
        .then(|| Failure::new("invalid-input", format!("{kind}: {}", issues.join("; "))))
}
