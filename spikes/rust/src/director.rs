//! The director (§5): the pure decision function a run executes.

use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};

use crate::event::shapes::Ref;
use crate::event::{
    Actor, Decision, Event, Failure, Id, IsoTime, Issued, Name, NewEvent, Payload, FORMAT,
};
use crate::json::{object, to_json};
use crate::modules::Module;
use crate::state::{reduce, RunState};
use crate::time::iso_ms;

/// Why `decide` is called, written as §5's `Cause`.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Cause {
    /// The run's first decision; `at` is the `run.started` event's.
    Started { at: IsoTime },
    /// An input, as the log records it but without its `sigs`.
    Input { event: Box<Event> },
    /// A port's answer, with the intent it answers.
    Outcome {
        event: Box<Event>,
        intent: Box<Event>,
    },
}

impl Cause {
    /// The kind of the event decided on, or `started`.
    pub fn kind(&self) -> String {
        match self {
            Cause::Started { .. } => "started".into(),
            Cause::Input { event } | Cause::Outcome { event, .. } => event.payload.kind(),
        }
    }
}

/// What a director asks of the executor (§5). It is judged as the JSON it
/// is on the wire, so one a Rust director builds and one read from another
/// language are refused alike.
#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    /// A decision; the executor fills the envelope.
    Append(Decision),
    /// A call of a driven port, under the intent id the director names or
    /// one the executor mints.
    Issue {
        input: Issued,
        intent_id: Option<Id>,
    },
    /// An event or a call of a module the director carries.
    Module {
        kind: String,
        data: Value,
        key: Option<String>,
        intent_id: Option<Id>,
    },
    Complete {
        output: Option<Ref>,
    },
    Fail {
        error: Failure,
    },
    /// A command as a director in another language wrote it, whether or not
    /// it is one.
    Wire(Value),
}

impl Command {
    pub fn to_json(&self) -> Value {
        match self {
            Command::Append(decision) => {
                let event = json!({ "kind": decision.kind(), "data": decision.data() });
                json!({ "type": "append", "event": event })
            }
            Command::Issue { input, intent_id } => {
                let (port, op) = input.op().name().split_once('.').unwrap_or_default();
                object([
                    ("type", Some(json!("issue"))),
                    ("port", Some(json!(port))),
                    ("op", Some(json!(op))),
                    ("input", Some(input.to_json())),
                    ("intentId", intent_id.as_ref().map(to_json)),
                ])
            }
            Command::Module {
                kind,
                data,
                key,
                intent_id,
            } => object([
                ("type", Some(json!("module"))),
                ("kind", Some(json!(kind))),
                ("data", Some(data.clone())),
                ("key", key.as_ref().map(to_json)),
                ("intentId", intent_id.as_ref().map(to_json)),
            ]),
            Command::Complete { output } => object([
                ("type", Some(json!("complete"))),
                ("output", output.as_ref().map(to_json)),
            ]),
            Command::Fail { error } => json!({ "type": "fail", "error": error }),
            Command::Wire(command) => command.clone(),
        }
    }
}

/// The state with a decision a director is about to append folded in, for
/// one that decides further on it within the same `decide`. The envelope is
/// a stand-in: the executor's comes with the append.
///
/// # Panics
///
/// Never: the ids it makes up are ids.
pub fn apply_decision(mut state: RunState, decision: Decision) -> RunState {
    let seq = state.head + 1;
    let run_id = state.status.run_id.clone();
    let event = NewEvent {
        v: FORMAT,
        run_id: run_id.unwrap_or_else(|| Id::new("draft").expect("an id")),
        id: Id::new(format!("draft-{seq}")).expect("draft- and a number make an id"),
        at: iso_ms(0),
        causation_id: None,
        actor: Actor {
            executor_id: Name::new("director").expect("a name"),
            lease: 1,
        },
        payload: Payload::Decision(decision),
        prev: None,
        proof: None,
        blobs: None,
    };
    reduce(&mut state, &Event { seq, event });
    state
}

/// A director's `decide` threw: the run fails `director-error`, naming
/// what was thrown.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct DirectorError(pub String);

pub trait Director: Send + Sync {
    /// `directorRef` on `run.started` and `director.resolved`: a name (§1).
    fn director_ref(&self) -> &str;
    /// `directorHash` on `director.resolved`.
    fn hash(&self) -> &str;
    /// The directors it may spawn, held with it.
    fn directors(&self) -> Vec<Arc<dyn Director>> {
        Vec::new()
    }
    /// The modules it declares on `director.resolved` and decides with. The
    /// same ones each time, so a state folded with them is kept.
    fn modules(&self) -> Vec<Arc<dyn Module>> {
        Vec::new()
    }
    /// Pure: the same state and cause give the same commands.
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError>;
}

/// How an executor finds the director of a run.
pub trait Resolver: Send + Sync {
    /// The director that decides a run of `reference` whose log names
    /// `hash`.
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>>;

    /// Whether any version of `reference` is held, current or kept.
    fn holds(&self, reference: &str) -> bool;
}

/// The directors an executor holds: current ones and kept versions,
/// resolved by `pickDirector` (§8.3).
#[derive(Clone, Default)]
pub struct Directors {
    current: Vec<Arc<dyn Director>>,
    previous: Vec<Arc<dyn Director>>,
}

/// Two current directors under one ref: which decides a new run is not
/// known.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("two directors have the ref {0}: keep one, and the other as a previous version")]
pub struct TwoCurrent(String);

/// Every director `roots` reach, each version once, in the order met.
fn reached(roots: Vec<Arc<dyn Director>>) -> Vec<Arc<dyn Director>> {
    let mut found: Vec<Arc<dyn Director>> = Vec::new();
    let mut queue: std::collections::VecDeque<_> = roots.into();
    while let Some(director) = queue.pop_front() {
        let same = |held: &Arc<dyn Director>| {
            held.director_ref() == director.director_ref() && held.hash() == director.hash()
        };
        if !found.iter().any(same) {
            queue.extend(director.directors());
            found.push(director);
        }
    }
    found
}

impl Directors {
    /// Every director reached from the current ones and from the kept
    /// versions.
    pub fn reaching(
        current: Vec<Arc<dyn Director>>,
        previous: Vec<Arc<dyn Director>>,
    ) -> Result<Self, TwoCurrent> {
        let current = reached(current);
        for (i, director) in current.iter().enumerate() {
            let twin = |other: &Arc<dyn Director>| other.director_ref() == director.director_ref();
            if current[i + 1..].iter().any(twin) {
                return Err(TwoCurrent(director.director_ref().to_string()));
            }
        }
        Ok(Self {
            current,
            previous: reached(previous),
        })
    }

    pub fn new(current: Vec<Arc<dyn Director>>) -> Self {
        Self {
            current,
            previous: Vec::new(),
        }
    }

    pub fn with_previous(mut self, previous: Vec<Arc<dyn Director>>) -> Self {
        self.previous = previous;
        self
    }

    pub fn current(&self) -> impl Iterator<Item = &Arc<dyn Director>> {
        self.current.iter()
    }
}

impl Resolver for Directors {
    /// The hash held for `hash`, else the current version of `reference`.
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
        let of_ref = |d: &&Arc<dyn Director>| d.director_ref() == reference;
        let held = hash.and_then(|hash| {
            self.current
                .iter()
                .chain(&self.previous)
                .filter(of_ref)
                .find(|d| d.hash() == hash)
        });
        held.or_else(|| self.current.iter().find(of_ref)).cloned()
    }

    fn holds(&self, reference: &str) -> bool {
        (self.current.iter().chain(&self.previous)).any(|d| d.director_ref() == reference)
    }
}
