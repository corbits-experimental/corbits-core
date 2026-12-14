//! The director (§5): the pure decision function a run executes.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::event::issues;
use crate::event::kind::{classify, Class, KindOf};
use crate::event::shapes::Ref;
use crate::event::{Decision, Event, Failure, Id, IsoTime, Issued, Op};
use crate::state::RunState;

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
    pub fn describe(&self) -> String {
        match self {
            Cause::Started { .. } => "started".into(),
            Cause::Input { event } | Cause::Outcome { event, .. } => {
                format!("{} (seq {})", event.payload.kind(), event.seq)
            }
        }
    }
}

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
    Complete {
        output: Option<Ref>,
    },
    Fail {
        error: Failure,
    },
}

/// A command a director wrote as JSON that is not one (§5): the run fails
/// `invalid-commands` with it.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct InvalidCommand(String);

/// The wire form of a command, before its event or input is read.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum WireCommand {
    Append {
        event: Draft,
    },
    Issue {
        port: String,
        op: String,
        input: Value,
        #[serde(default, rename = "intentId")]
        intent_id: Option<Id>,
    },
    Complete {
        #[serde(default)]
        output: Option<Ref>,
    },
    Fail {
        error: Failure,
    },
}

/// `DecisionDraft`: a decision's `{ kind, data }`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    kind: String,
    data: Value,
}

impl Command {
    /// Reads a command as a director that is not Rust writes it, with the
    /// refusal the executor records as `invalid-commands`.
    pub fn from_json(value: Value) -> Result<Command, InvalidCommand> {
        let command =
            issues::read(value).map_err(|issues| InvalidCommand(format!("a command: {issues}")))?;
        match command {
            WireCommand::Append { event } => append(event),
            WireCommand::Issue {
                port,
                op,
                input,
                intent_id,
            } => {
                let name = format!("{port}.{op}");
                let Some(op) = Op::parse(&name) else {
                    return Err(InvalidCommand(format!(
                        "issue of {name}, which is no op of PORT_OPS"
                    )));
                };
                let input = Issued::from_json(op, input).map_err(|issues| {
                    InvalidCommand(format!("issue of {name}: {}", issues.under("input")))
                })?;
                Ok(Command::Issue { input, intent_id })
            }
            WireCommand::Complete { output } => Ok(Command::Complete { output }),
            WireCommand::Fail { error } => Ok(Command::Fail { error }),
        }
    }
}

fn append(Draft { kind, data }: Draft) -> Result<Command, InvalidCommand> {
    let refused = |why: &str| Err(InvalidCommand(format!("append of {kind}, {why}")));
    match classify(&kind) {
        KindOf::Kernel(Class::Decision) => {
            let read = Decision::from_data(&kind, data).expect("classify read a kernel decision");
            read.map(Command::Append).map_err(|issues| {
                InvalidCommand(format!("append of {kind}: {}", issues.under("data")))
            })
        }
        KindOf::Module {
            class: Class::Decision,
            ..
        } => refused("a module's decision, and this executor carries no module"),
        KindOf::Kernel(_) | KindOf::Module { .. } => refused("which is not a decision"),
        KindOf::Unknown => refused("which is no kind of the protocol"),
    }
}

/// Why a director's `decide` gave no commands.
#[derive(Debug, thiserror::Error)]
pub enum DirectorError {
    /// It threw: the run fails `director-error`, naming what was thrown.
    #[error("{0}")]
    Threw(String),
    /// It answered something that is not a command: the run fails
    /// `invalid-commands`.
    #[error(transparent)]
    Commands(#[from] InvalidCommand),
}

pub trait Director: Send + Sync {
    /// `directorRef` on `run.started` and `director.resolved`: a name (§1).
    fn director_ref(&self) -> &str;
    /// `directorHash` on `director.resolved`.
    fn hash(&self) -> &str;
    /// Pure: the same state and cause give the same commands.
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError>;
}

/// The directors an executor holds: current ones and kept versions,
/// resolved by `pickDirector` (§8.3).
#[derive(Clone, Default)]
pub struct Directors {
    current: Vec<Arc<dyn Director>>,
    previous: Vec<Arc<dyn Director>>,
}

impl Directors {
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

    /// The hash held for `hash`, else the current version of `reference`.
    pub fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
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

    /// Whether any version of `reference` is held, current or kept.
    pub fn holds(&self, reference: &str) -> bool {
        (self.current.iter().chain(&self.previous)).any(|d| d.director_ref() == reference)
    }

    pub fn current(&self) -> impl Iterator<Item = &Arc<dyn Director>> {
        self.current.iter()
    }
}
