//! The log's events (§2.1, §3): the envelope, every kernel kind and the
//! module wrappers, parsed from JSON and written back. The format is closed.

pub mod decision;
pub mod input;
pub mod issues;
pub mod kind;
pub mod number;
pub mod port;
pub mod shapes;
pub mod text;
mod wire;

use std::ops::Deref;

pub use decision::Decision;
pub use input::Input;
pub use kind::Class;
pub use port::{Issued, Op, PortResult, Recorded};
pub use shapes::Failure;
pub use text::{Id, InputId, IsoTime, Name};
pub(crate) use wire::writes_back;
pub use wire::{
    event_issues, parse_event, parse_new_event, parse_new_input, ParseError, MAX_DEPTH,
};

use serde_json::Value;
use shapes::{BlobEntry, Proof, Sigs};
use text::{NonEmpty, Principal};

/// The format this reader reads and writes (§8.2).
pub const FORMAT: u64 = 1;

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Actor {
    pub executor_id: Name,
    #[serde(deserialize_with = "number::lease")]
    pub lease: u64,
}

/// An event before the store assigns `seq`.
#[derive(Clone, Debug, PartialEq)]
pub struct NewEvent {
    pub v: u64,
    pub run_id: Id,
    pub id: Id,
    pub at: IsoTime,
    pub causation_id: Option<Id>,
    pub actor: Actor,
    pub payload: Payload,
    pub prev: Option<NonEmpty>,
    pub proof: Option<Proof>,
    pub blobs: Option<Vec<BlobEntry>>,
}

/// An event as the log holds it.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub seq: u64,
    pub event: NewEvent,
}

impl Deref for Event {
    type Target = NewEvent;
    fn deref(&self) -> &NewEvent {
        &self.event
    }
}

/// An event's `kind` and `data`.
#[derive(Clone, Debug, PartialEq)]
pub enum Payload {
    Decision(Decision),
    Intent(Intent),
    Outcome(Outcome),
    Input(Input),
    ModuleDecision(ModuleDecision),
    ModuleInput(ModuleInput),
}

impl Payload {
    pub fn class(&self) -> Class {
        match self {
            Payload::Decision(_) | Payload::ModuleDecision(_) => Class::Decision,
            Payload::Intent(_) => Class::Intent,
            Payload::Outcome(_) => Class::Outcome,
            Payload::Input(_) | Payload::ModuleInput(_) => Class::Input,
        }
    }

    pub fn kind(&self) -> String {
        wire::kind_of(self)
    }

    pub fn input_id(&self) -> Option<&InputId> {
        match self {
            Payload::Input(input) => Some(input.input_id()),
            Payload::ModuleInput(input) => Some(&input.input_id),
            _ => None,
        }
    }
}

/// What an intent asks of a port: a kernel op or a module's.
#[derive(Clone, Debug, PartialEq)]
pub enum Call {
    Kernel(Issued),
    Module {
        module: String,
        op: String,
        key: Option<NonEmpty>,
        input: Value,
    },
}

impl Call {
    /// `<port>.<op>` or `<module>:<op>`, the kind without its class.
    pub fn name(&self) -> String {
        match self {
            Call::Kernel(issued) => issued.op().name().to_string(),
            Call::Module { module, op, .. } => format!("{module}:{op}"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Intent {
    pub intent_id: Id,
    pub call: Call,
}

/// A port's answer as recorded: a kernel op's typed output or a module
/// op's opaque one.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    Kernel(PortResult<Recorded>),
    Module {
        module: String,
        op: String,
        result: PortResult<Value>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub intent_id: Id,
    /// The op the outcome answers, `<port>.<op>` or `<module>:<op>`.
    pub op: String,
    pub answer: Answer,
}

impl Outcome {
    pub fn failure(&self) -> Option<&Failure> {
        match &self.answer {
            Answer::Kernel(result) => result.failure(),
            Answer::Module { result, .. } => result.failure(),
        }
    }

    pub fn recorded(&self) -> Option<&Recorded> {
        match &self.answer {
            Answer::Kernel(PortResult::Ok(recorded)) => Some(recorded),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModuleDecision {
    pub module: String,
    pub name: String,
    pub data: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModuleInput {
    pub module: String,
    pub name: String,
    pub input_id: InputId,
    pub principal: Option<Principal>,
    pub sigs: Option<Sigs>,
    pub data: Value,
}

/// `{ kind, data }` of an input as the inbox carries it, not yet read: the
/// executor records what it cannot take as `input.refused` in its place
/// (§3.6), so the inbox holds any object with a `kind` and a non-empty
/// `data.inputId`, the two an `input.refused` names and the inbox acks by.
#[derive(Clone, Debug, PartialEq)]
pub struct NewInput {
    value: Value,
    input_id: InputId,
}

impl NewInput {
    pub fn new(value: Value) -> Result<Self, ParseError> {
        let kind = value.get("kind").is_some_and(Value::is_string);
        let input_id = (value.get("data").and_then(|data| data.get("inputId")))
            .and_then(Value::as_str)
            .and_then(|id| InputId::new(id).ok());
        match input_id {
            Some(input_id) if kind => Ok(Self { value, input_id }),
            _ => Err(ParseError::Shape(
                "an input has a kind and a non-empty data.inputId".into(),
            )),
        }
    }

    pub fn kind(&self) -> &str {
        self.value["kind"].as_str().unwrap_or_default()
    }

    pub fn input_id(&self) -> &InputId {
        &self.input_id
    }

    /// The input as the inbox holds it, its `blobs` among it.
    pub fn as_value(&self) -> &Value {
        &self.value
    }

    pub fn data(&self) -> &Value {
        &self.value["data"]
    }

    /// `parseNewInput`: the input read as the kind it says it is.
    pub fn payload(&self) -> Result<Payload, ParseError> {
        parse_new_input(self.value.clone())
    }
}

impl serde::Serialize for NewInput {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.value.serialize(serializer)
    }
}

impl<'de> serde::Deserialize<'de> for NewInput {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        NewInput::new(Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}
