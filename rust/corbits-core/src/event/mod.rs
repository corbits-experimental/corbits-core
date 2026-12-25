//! The log's events (§2.1, §3): the envelope, every kernel kind and the
//! module wrappers, parsed from JSON and written back. The format is closed.

pub mod classed;
pub mod decision;
pub mod input;
pub mod issues;
pub mod kind;
mod module_names;
pub mod number;
pub mod port;
pub mod shapes;
pub mod text;
mod wire;
pub(crate) mod words;

use std::borrow::Cow;
use std::num::NonZeroU64;
use std::ops::Deref;

pub use decision::Decision;
pub use input::Input;
pub use issues::{Issue, IssueKind, Issues};
pub use kind::Class;
pub use port::{Issued, Op, PortResult, Recorded};
pub use shapes::Failure;
pub use text::{Id, InputId, IsoTime, Name};
pub(crate) use wire::writes_back;
pub use wire::{
    event_issues, parse_event, parse_new_event, parse_new_input, ParseError, ParsedInput, MAX_DEPTH,
};

use decision::{ValuePosition, ValueRef};
use serde_json::Value;
use shapes::{BlobEntry, Blobs, Proof, Sigs};
use text::{LocalName, ModuleName, NonEmpty, Principal};

/// The format this reader reads and writes (§8.2).
pub const FORMAT: u64 = 1;

/// Who wrote an event: an executor, and the lease it held the run under.
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Actor {
    /// The executor's name, that of the credential it calls the node with.
    pub executor_id: Name,
    /// The lease's number. A store takes an event only of the greatest lease it
    /// has seen for the run.
    #[serde(deserialize_with = "number::from_one")]
    pub lease: NonZeroU64,
}

/// An event before the store assigns `seq`.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct NewEvent {
    v: u64,
    /// The run whose log it belongs to.
    pub run_id: Id,
    /// The writer's id for it. An append sent again with the same id is not
    /// written twice.
    pub id: Id,
    /// When its writer decided it, not when a store wrote it.
    pub at: IsoTime,
    /// The event this one follows from. An outcome names its intent; inputs,
    /// intents and `run.started` name none.
    pub causation_id: Option<Id>,
    /// Who wrote it.
    pub actor: Actor,
    /// What happened, written as `kind` and `data`.
    pub payload: Payload,
    /// The link of the event before it, which the node's integrity scheme
    /// writes and a writer leaves out.
    pub prev: Option<NonEmpty>,
    /// The node's own signature, which a writer leaves out too.
    pub proof: Option<Proof>,
    /// The values of `payload` that are in the run's blobs.
    pub blobs: Option<Blobs>,
    pub(crate) said: Said,
}

/// What an answer from outside holds, as it was written: the typed payload
/// no longer knows the order of its keys, which a workflow's log keeps. Two
/// events that differ in nothing else are equal.
#[derive(Clone, Default)]
pub(crate) struct Said(pub Option<std::sync::Arc<Value>>);

impl PartialEq for Said {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl std::fmt::Debug for Said {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Said")
    }
}

impl NewEvent {
    /// An event of this format, with every optional key absent.
    pub fn new(run_id: Id, id: Id, at: IsoTime, actor: Actor, payload: Payload) -> Self {
        Self {
            v: FORMAT,
            run_id,
            id,
            at,
            causation_id: None,
            actor,
            payload,
            prev: None,
            proof: None,
            blobs: None,
            said: Said::default(),
        }
    }

    /// Its kind, as the log spells it: `run.completed`, `intent.tools.run`.
    ///
    /// ```
    /// # async fn count(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// let events = run.events().await?;
    /// let asked = events.iter().filter(|event| event.kind() == "intent.inference.complete");
    /// println!("the model was asked {} times", asked.count());
    /// # Ok(()) }
    /// ```
    pub fn kind(&self) -> Cow<'static, str> {
        self.payload.kind()
    }

    /// The format the event is written in: [`FORMAT`], unless a store hands
    /// on one of a newer writer.
    pub fn v(&self) -> u64 {
        self.v
    }

    /// Makes it an event of another format, to test how one is refused.
    #[doc(hidden)]
    pub fn set_format(&mut self, v: u64) {
        self.v = v;
    }
}

/// An event as the log holds it. Its `seq` counts the run's events from 1.
///
/// `serde_json` writes it with every number's value kept, though a large or
/// a small one not always as JavaScript spells it; `codec::json::encode`
/// writes the text `JSON.stringify` does.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// Its place in the log, which the store assigned.
    pub seq: u64,
    /// What its writer sent, and the `prev` and `proof` a node adds.
    pub event: NewEvent,
}

impl Event {
    /// Where each of its values is that is in a blob: what
    /// [`Removal::named`](crate::Removal::named) takes, and with a value the
    /// bytes it names, such as an attached image. Bytes named by a value that
    /// stayed in its event go by the [`ValueRef::Bytes`] of their blob.
    pub fn spilled(&self) -> Vec<ValueRef> {
        let Some(seq) = NonZeroU64::new(self.seq) else {
            return Vec::new();
        };
        let at = |entry: &BlobEntry| {
            let path = entry.path.clone();
            ValueRef::Position(ValuePosition { seq, path })
        };
        let entries = self.blobs.iter().flatten();
        let values = entries.filter(|entry| entry.media_type.is_none());
        values.map(at).collect()
    }
}

impl Deref for Event {
    type Target = NewEvent;
    fn deref(&self) -> &NewEvent {
        &self.event
    }
}

/// An event's `kind` and `data`.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Payload {
    /// A decision of the kernel's.
    Decision(Decision),
    /// What is about to be asked of a port, the kernel's or a module's.
    Intent(Intent),
    /// What a port answered, the kernel's or a module's.
    Outcome(Outcome),
    /// An input of the kernel's.
    Input(Input),
    /// A decision of a module's.
    ModuleDecision(ModuleDecision),
    /// An input of a module's.
    ModuleInput(ModuleInput),
}

impl Payload {
    /// Which of the four classes it is of, a module's among them.
    pub fn class(&self) -> Class {
        match self {
            Payload::Decision(_) | Payload::ModuleDecision(_) => Class::Decision,
            Payload::Intent(_) => Class::Intent,
            Payload::Outcome(_) => Class::Outcome,
            Payload::Input(_) | Payload::ModuleInput(_) => Class::Input,
        }
    }

    /// The event's `kind`, as the log spells it.
    pub fn kind(&self) -> Cow<'static, str> {
        match self {
            Payload::Decision(decision) => decision.kind().into(),
            Payload::Input(input) => input.kind().into(),
            Payload::Intent(Intent { call, .. }) => match call {
                Call::Kernel(issued) => issued.op().intent().into(),
                Call::Module { module, op, .. } => format!("intent.{module}:{op}").into(),
            },
            Payload::Outcome(Outcome { answer, .. }) => match answer {
                Answer::Kernel(answer) => answer.op().outcome().into(),
                Answer::Module { module, op, .. } => format!("outcome.{module}:{op}").into(),
            },
            Payload::ModuleDecision(d) => format!("{}:{}", d.module, d.name).into(),
            Payload::ModuleInput(i) => format!("input.{}:{}", i.module, i.name).into(),
        }
    }

    /// The id the inbox knows an input by, or `None` for any other class.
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
    /// An op of one of the kernel's ports.
    Kernel(Issued),
    /// An op of a module's.
    Module {
        /// The module that defines the op.
        module: ModuleName,
        /// The op, by its name within the module.
        op: LocalName,
        /// Makes the op safe to call again: a port that has answered the key
        /// answers the same.
        key: Option<NonEmpty>,
        /// What the op is given, which only the module reads.
        input: Value,
    },
}

impl Call {
    /// `<port>.<op>` or `<module>:<op>`, the kind without its class.
    pub fn name(&self) -> Cow<'static, str> {
        match self {
            Call::Kernel(issued) => issued.op().name().into(),
            Call::Module { module, op, .. } => format!("{module}:{op}").into(),
        }
    }
}

/// What is about to be asked of a port, logged before it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Intent {
    /// What the outcome names it by.
    pub intent_id: Id,
    /// The op, and what it is given.
    pub call: Call,
}

/// A port's answer as recorded: a kernel op's typed output or a module
/// op's opaque one.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    /// The answer to a kernel op.
    Kernel(KernelAnswer),
    /// The answer to a module's op.
    Module {
        /// The module that defines the op.
        module: ModuleName,
        /// The op, by its name within the module.
        op: LocalName,
        /// What it gave, which only the module reads, or why it failed.
        result: PortResult<Value>,
    },
}

/// What a kernel op answered: an output of that op, or a failure.
#[derive(Clone, Debug, PartialEq)]
pub struct KernelAnswer {
    op: Op,
    result: PortResult<Recorded>,
}

impl KernelAnswer {
    /// An ok answer, of the op whose output `recorded` is.
    pub fn ok(recorded: Recorded) -> Self {
        Self {
            op: recorded.op(),
            result: PortResult::Ok(recorded),
        }
    }

    /// The answer of an `op` that failed.
    pub fn failed(op: Op, failure: Failure) -> Self {
        Self {
            op,
            result: PortResult::Err(failure),
        }
    }

    /// The op answered.
    pub fn op(&self) -> Op {
        self.op
    }

    /// The output, always of [`op`](Self::op), or the failure.
    pub fn result(&self) -> &PortResult<Recorded> {
        &self.result
    }
}

/// What a port answered an intent.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    /// The intent answered.
    pub intent_id: Id,
    /// What the port gave, or why it failed.
    pub answer: Answer,
}

impl Outcome {
    /// The op the outcome answers, `<port>.<op>` or `<module>:<op>`.
    pub fn name(&self) -> Cow<'static, str> {
        match &self.answer {
            Answer::Kernel(answer) => answer.op.name().into(),
            Answer::Module { module, op, .. } => format!("{module}:{op}").into(),
        }
    }

    /// The kernel op it answers, or `None` for a module's.
    pub fn op(&self) -> Option<Op> {
        match &self.answer {
            Answer::Kernel(answer) => Some(answer.op),
            Answer::Module { .. } => None,
        }
    }

    /// Why the op failed, or `None` when it did not.
    pub fn failure(&self) -> Option<&Failure> {
        match &self.answer {
            Answer::Kernel(answer) => answer.result.failure(),
            Answer::Module { result, .. } => result.failure(),
        }
    }

    /// What a kernel op gave, or `None` for one that failed and for a
    /// module's.
    pub fn recorded(&self) -> Option<&Recorded> {
        match &self.answer {
            Answer::Kernel(answer) => answer.result.as_ref().ok(),
            Answer::Module { .. } => None,
        }
    }
}

/// A decision of a module's own, whose data only the module reads.
#[derive(Clone, Debug, PartialEq)]
pub struct ModuleDecision {
    /// The module that defines the kind.
    pub module: ModuleName,
    /// The kind within the module, after its `:`.
    pub name: LocalName,
    /// What was decided, in the module's shape.
    pub data: Value,
}

/// An input of a module's own, whose data only the module reads.
#[derive(Clone, Debug, PartialEq)]
pub struct ModuleInput {
    /// The module that defines the kind.
    pub module: ModuleName,
    /// The kind within the module, after its `:`.
    pub name: LocalName,
    /// What the inbox takes it once under: `<module>:` and the sender's id.
    pub input_id: InputId,
    /// Who sent it, as the node authenticated them.
    pub principal: Option<Principal>,
    /// What that principal signed, a claim for a reader to check.
    pub sigs: Option<Sigs>,
    /// What arrived, in the module's shape.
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
    /// `value` as an input, or a [`ParseError`] when it has no `kind` or no
    /// non-empty `data.inputId`.
    pub fn new(value: Value) -> Result<Self, ParseError> {
        let kind = value.get("kind").is_some_and(Value::is_string);
        let input_id = (value.get("data").and_then(|data| data.get("inputId")))
            .and_then(Value::as_str)
            .and_then(|id| InputId::new(id).ok());
        match input_id {
            Some(input_id) if kind => Ok(Self { value, input_id }),
            _ => Err("an input has a kind and a non-empty data.inputId".into()),
        }
    }

    /// The kind it says it is, which may be none there is.
    pub fn kind(&self) -> &str {
        self.value["kind"].as_str().unwrap_or_default()
    }

    /// The id the inbox takes it once under and acks it by.
    pub fn input_id(&self) -> &InputId {
        &self.input_id
    }

    /// The input as the inbox holds it, its `blobs` among it.
    pub fn as_value(&self) -> &Value {
        &self.value
    }

    /// Its `data` as sent, not yet checked against its kind.
    pub fn data(&self) -> &Value {
        &self.value["data"]
    }

    /// `parseNewInput`: the input read as the kind it says it is.
    pub fn payload(&self) -> Result<Payload, ParseError> {
        parse_new_input(self.value.clone()).map(|read| read.payload)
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
