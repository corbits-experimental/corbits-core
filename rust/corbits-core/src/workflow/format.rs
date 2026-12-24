//! The format of durable functions, as a run's log holds it: the module
//! `durable`, the record each step has as the input of its `step.started`,
//! and the ids made of a step. Every engine of any language writes the same
//! (`sdk/durable` of the conformance rules).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::sync::{Arc, LazyLock};

use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};

use super::refused::{check_asked, check_undo};
use crate::event::decision::GateType;
use crate::event::shapes::{present, InferenceSourceRef, Object, Ref};
use crate::event::{Failure, Id};
use crate::fnv::fnv1a64;
use crate::ids::{child_run_id, safe_id};
use crate::modules::{InputName, Module, ModuleError, ModuleEvent, ModuleSpec, Shape};
use crate::refs::read_ref;
use crate::shaped::Shaped;
use crate::state::RunState;

/// The module's name, by which alone a run is known for a durable function's.
pub(super) const NAME: &str = "durable";

/// The version of the whole format: of the records, the ids and the order of
/// what a decision writes too.
const VERSION: u64 = 1;

/// The code a run fails with that was denied at a gate it was
/// [parked at](is_parked_at): what it did is then undone. Approved, its
/// function is tried again.
pub const CHANGED: &str = "durable-changed";

/// The gate a run is parked at, the `park`th time it is: each has its own, so
/// an answer says which problem it is about.
pub(super) fn changed_gate(park: usize) -> String {
    format!("{CHANGED}-{park}")
}

/// Whether the gate is one a run is parked at, when its function no longer
/// does what the run's log says it did: `durable-changed-1`, and `-2` when it
/// is parked again. No step of a workflow has such an id.
pub fn is_parked_at(gate_id: &str) -> bool {
    let park = gate_id.strip_prefix(CHANGED);
    park.is_some_and(|park| park.starts_with('-'))
}

/// The step a stop is taken as.
pub(super) const STOP_STEP: &str = "durable-stop";

/// Ends a workflow in good order: what the function waits for is let go,
/// what it did is undone, and the run fails as `stopped`.
/// [`Run::stop`](crate::Run::stop) sends it. A cancel ends a run at once and
/// undoes nothing: [`Reading::owed`](super::Reading::owed) says what it left.
pub const STOP: InputName<Stop> = InputName::new(NAME, "stop");

/// Why a run is to stop.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, crate::Shaped)]
#[non_exhaustive]
pub struct Stop {
    /// In words, which the run fails with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Stop {
    /// For this reason.
    pub fn because(reason: impl Into<String>) -> Self {
        Self {
            reason: Some(reason.into()),
        }
    }
}

// In a record a key that need not be there holds no `null` either: nobody can
// tell what whoever wrote that meant.

/// How often a step is tried.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Retry {
    pub attempts: u64,
    pub backoff_ms: u64,
    /// The longest wait between two attempts: a day where there is none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub max_backoff_ms: Option<u64>,
    /// The codes that alone are tried again.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub only: Option<Vec<String>>,
    /// The codes that never are.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub unless: Option<Vec<String>>,
}

impl Retry {
    /// Whether a failure of this code is among those tried again.
    pub fn takes(&self, code: Option<&str>) -> bool {
        let names = |codes: &Vec<String>| codes.iter().any(|named| Some(&**named) == code);
        !self.unless.as_ref().is_some_and(names) && self.only.as_ref().is_none_or(names)
    }
}

/// What a step asks for.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum What {
    Call(Call),
    Op(Op),
    Child(Child),
    Prompt(Prompt),
    Gate(Gate),
    Signal(Signal),
    Message,
    Input(Input),
    Sleep(Sleep),
    Until(Until),
    Now,
    /// The undo of a step the function no longer waits for.
    Undo(UndoOf),
    /// No function asks for this one: a stop is taken as it.
    Stop,
}

impl What {
    /// Whether it does something outside the run, which a lost answer leaves
    /// in doubt.
    pub fn has_effect(&self) -> bool {
        matches!(
            self,
            Self::Call(_) | Self::Op(_) | Self::Child(_) | Self::Prompt(_)
        )
    }

    /// What a record asks for under this key, any key within that is not known
    /// here let be.
    fn read(kind: &str, asked: &Value) -> Option<Self> {
        if !asked.is_object() {
            return None;
        }
        match kind {
            "call" => Call::deserialize(asked).map(Self::Call),
            "op" => Op::deserialize(asked).map(Self::Op),
            "child" => Child::deserialize(asked).map(Self::Child),
            "prompt" => Prompt::deserialize(asked).map(Self::Prompt),
            "gate" => Gate::deserialize(asked).map(Self::Gate),
            "signal" => Signal::deserialize(asked).map(Self::Signal),
            "message" => Ok(Self::Message),
            "input" => Input::deserialize(asked).map(Self::Input),
            "sleep" => Sleep::deserialize(asked).map(Self::Sleep),
            "until" => Until::deserialize(asked).map(Self::Until),
            "now" => Ok(Self::Now),
            "undo" => UndoOf::deserialize(asked).map(Self::Undo),
            _ => Ok(Self::Stop),
        }
        .ok()
    }

    /// The step whose undo it awaits.
    pub fn undoes(&self) -> Option<&str> {
        match self {
            Self::Undo(undo) => Some(&undo.step),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct UndoOf {
    pub step: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Call {
    pub tool: String,
    pub with: Object,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[allow(clippy::struct_field_names, reason = "the record names it so")]
pub(super) struct Op {
    pub module: String,
    pub op: String,
    /// A log's step may have none, and one a function asks for always does.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub with: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Child {
    pub director: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub hash: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub with: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Prompt {
    #[serde(deserialize_with = "source")]
    pub source: InferenceSourceRef,
    pub instructions: String,
    pub about: String,
}

/// The source of a log's prompt: an event's own takes no key it does not know.
fn source<'de, D: Deserializer<'de>>(held: D) -> Result<InferenceSourceRef, D::Error> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Held {
        source_id: String,
        #[serde(default, deserialize_with = "present")]
        model: Option<String>,
    }
    let Held { source_id, model } = Held::deserialize(held)?;
    let mut source = InferenceSourceRef::new(source_id);
    source.model = model;
    Ok(source)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Gate {
    #[serde(rename = "type")]
    pub gate_type: GateType,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub request: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Signal {
    pub name: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub of: Option<String>,
}

/// An input of a module, by its kind: `input.<module>:<name>`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Input {
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Sleep {
    pub ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Until {
    pub at: crate::event::IsoTime,
}

/// A step's record: every choice that decides what becomes of it.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Record {
    /// Its place among the steps the function began, from 1. No undo has one.
    pub n: Option<u64>,
    pub what: What,
    pub retry: Option<Retry>,
    pub timeout_ms: Option<u64>,
    /// A repeat does no harm, so what is in doubt may be done again.
    pub idempotent: bool,
    /// The record of the step that takes its effect back.
    pub undo: Option<Box<Record>>,
    /// Of an undo alone: the argument that is given its step's output.
    pub output_as: Option<String>,
    /// Of an undo a log holds: all of it, with what this release does not
    /// know. It is made as it was asked for, whichever release does it.
    logged: Option<Box<Value>>,
}

/// The most a record's `n` may be, 2^53 - 1: past it, two numbers of a log
/// read as one.
const MOST: u64 = 9_007_199_254_740_991;

/// What `read` makes of a field, if it is there. `None` where it cannot.
#[allow(clippy::option_option, reason = "for `?`: none, or none to read")]
fn optional<T>(field: Option<&Value>, read: impl Fn(&Value) -> Option<T>) -> Option<Option<T>> {
    field.map_or(Some(None), |field| read(field).map(Some))
}

impl Record {
    pub fn new(what: What) -> Self {
        Self {
            n: None,
            what,
            retry: None,
            timeout_ms: None,
            idempotent: false,
            undo: None,
            output_as: None,
            logged: None,
        }
    }

    /// The record a step holds, unless it cannot be read: the cases of
    /// `durable.read.unreadable`, among them all that a function would be
    /// refused. A key that is not known here is let be.
    pub fn of(step: &str, held: &Ref) -> Option<Self> {
        let record = read_ref(&held.reference).ok()?;
        let mut read = Self::read(&record)?;
        if step == STOP_STEP || undone_by(step).is_some() {
            // It is no step of the function's, whatever it says.
            read.n = None;
        } else {
            read.n?;
        }
        Some(read)
    }

    fn read(record: &Value) -> Option<Self> {
        let fields = record.as_object()?;
        let mut asked = KINDS.iter().filter(|kind| fields.contains_key(**kind));
        // The undo of a step is what it asks for only where nothing else is.
        let kind = asked.next().copied();
        if asked.next().is_some() {
            return None;
        }
        let of = kind.unwrap_or("undo");
        let asked = fields.get(of)?;
        let what = What::read(of, asked)?;
        let undo = fields.get("undo").filter(|_| kind.is_some());
        let whole = |number: &Value| number.as_u64().filter(|n| (1..=MOST).contains(n));
        let read = Self {
            n: optional(fields.get("n"), whole)?,
            retry: optional(fields.get("retry"), |policy| {
                Retry::deserialize(policy).ok()
            })?,
            timeout_ms: optional(fields.get("timeoutMs"), whole)?,
            idempotent: optional(fields.get("idempotent"), |said| {
                (said == true).then_some(true)
            })?
            .is_some(),
            undo: optional(undo, Self::read_undo)?.map(Box::new),
            what,
            output_as: None,
            logged: None,
        };
        check_asked(&read).is_ok().then_some(read)
    }

    fn read_undo(undo: &Value) -> Option<Self> {
        let fields = undo.as_object()?;
        if fields.contains_key("n") || fields.contains_key("undo") {
            return None;
        }
        let mut read = Self::read(undo)?;
        if !matches!(read.what, What::Call(_) | What::Op(_) | What::Child(_)) {
            return None;
        }
        read.output_as = optional(fields.get("outputAs"), |key| key.as_str().map(Into::into))?;
        check_undo(&read).ok()?;
        read.logged = Some(Box::new(undo.clone()));
        Some(read)
    }

    /// The record of an undo's own step, which is given this output of the
    /// step it undoes.
    pub fn as_undo(&self, output: Option<Value>) -> Value {
        let logged = self.logged.as_deref().cloned();
        let mut undo = logged.unwrap_or_else(|| json!(self));
        if let Some(fields) = undo.as_object_mut() {
            fields.shift_remove("outputAs");
        }
        if let (Some(key), Some(output)) = (&self.output_as, output) {
            let kind = match self.what {
                What::Op(_) => "op",
                What::Child(_) => "child",
                _ => "call",
            };
            if let Some(with) = undo[kind]["with"].as_object_mut() {
                with.insert(key.clone(), output);
            }
        }
        undo
    }
}

/// What a step may ask for: a record has exactly one of these keys, or `undo`
/// alone.
const KINDS: [&str; 12] = [
    "call", "op", "child", "prompt", "gate", "signal", "message", "input", "sleep", "until", "now",
    "stop",
];

impl Serialize for Record {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut record = serializer.serialize_map(None)?;
        if let Some(n) = self.n {
            record.serialize_entry("n", &n)?;
        }
        match &self.what {
            What::Call(call) => record.serialize_entry("call", call),
            What::Op(op) => record.serialize_entry("op", op),
            What::Child(child) => record.serialize_entry("child", child),
            What::Prompt(prompt) => record.serialize_entry("prompt", prompt),
            What::Gate(gate) => record.serialize_entry("gate", gate),
            What::Signal(signal) => record.serialize_entry("signal", signal),
            What::Message => record.serialize_entry("message", &json!({})),
            What::Input(input) => record.serialize_entry("input", input),
            What::Sleep(sleep) => record.serialize_entry("sleep", sleep),
            What::Until(until) => record.serialize_entry("until", until),
            What::Now => record.serialize_entry("now", &json!({})),
            What::Undo(undo) => record.serialize_entry("undo", undo),
            What::Stop => record.serialize_entry("stop", &json!({})),
        }?;
        if let Some(retry) = &self.retry {
            record.serialize_entry("retry", retry)?;
        }
        if let Some(ms) = self.timeout_ms {
            record.serialize_entry("timeoutMs", &ms)?;
        }
        if self.idempotent {
            record.serialize_entry("idempotent", &true)?;
        }
        if let Some(undo) = &self.undo {
            record.serialize_entry("undo", undo)?;
        }
        if let Some(key) = &self.output_as {
            record.serialize_entry("outputAs", key)?;
        }
        record.end()
    }
}

/// Why a parked run's function does not fit its log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum Why {
    /// The log's record of the step cannot be read, or what it gave was
    /// erased, so the function cannot be run on past it.
    Unread,
    /// It asks for something else at the step than the log's.
    Asks,
    /// It begins the step, which the log does not hold.
    Begins,
    /// It lets go of the step, which the log still waits for.
    LetsGo,
    /// It waits for the step, which the log let go.
    Waits,
    /// It does not come to the step, which the log holds.
    Gone,
    /// It ends where the log goes on.
    Ends,
    /// Something this release has no word for, in the word of the SDK that
    /// parked the run.
    #[serde(untagged)]
    Other(String),
}

/// What does not fit between a function and a run's log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct Problem {
    /// What the function does otherwise.
    pub why: Why,
    /// At which step, unless it ended.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub step: Option<String>,
}

impl Problem {
    pub(super) fn new(why: Why, step: &str) -> Self {
        let step = Some(step.into());
        Self { why, step }
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let step = self.step.as_deref().unwrap_or("?");
        match &self.why {
            Why::Unread => write!(
                f,
                "this release cannot read what the log says step {step} asked for, or what it gave was erased"
            ),
            Why::Asks => write!(f, "the workflow now asks for something else at step {step}"),
            Why::Begins => write!(
                f,
                "the workflow now begins step {step}, which the log does not have there"
            ),
            Why::LetsGo => write!(
                f,
                "the workflow now lets go of step {step}, which the log still waits for"
            ),
            Why::Waits => write!(
                f,
                "the workflow now waits for step {step}, which the log let go"
            ),
            Why::Gone => write!(
                f,
                "the workflow no longer comes to step {step}, which the log holds"
            ),
            Why::Ends => f.write_str("the workflow now ends where the log goes on"),
            Why::Other(why) => write!(f, "the workflow does not fit the log at step {step}: {why}"),
        }
    }
}

struct Durable(ModuleSpec);

static DURABLE: LazyLock<Arc<Durable>> = LazyLock::new(|| {
    let step = || Shape::object().required("step", Shape::string());
    let whys = [
        "unread", "asks", "begins", "lets-go", "waits", "gone", "ends",
    ];
    let problem = Shape::object()
        .required("why", Shape::one_of(whys))
        .optional("step", Shape::string());
    let kept = Shape::object()
        .required("inputId", Shape::string())
        .required("kind", Shape::string())
        .optional("data", Shape::any());
    let parked = Shape::object()
        .required("problem", problem)
        .required("seen", u64::shape())
        .required("directorHash", Shape::string())
        .optional("was", Shape::string());
    let spec = ModuleSpec::builder(NAME)
        .version(VERSION)
        .event("kept", kept)
        .event("doubted", step())
        .event("late", step().optional("output", Shape::any()))
        .event("parked", parked)
        .event("ended", Shape::object().required("error", Shape::object()))
        .input("stop", Shape::object().optional("reason", Shape::string()))
        .build();
    Arc::new(Durable(spec.expect("its names and shapes are right")))
});

/// The module a workflow records in its run's log beside the protocol's own
/// events. A reader that has not the workflow holds this to
/// [read](super::Reading::of) where a run stands.
pub fn module() -> Arc<dyn Module> {
    DURABLE.clone()
}

impl Module for Durable {
    fn spec(&self) -> &ModuleSpec {
        &self.0
    }

    fn init(&self) -> Result<Value, ModuleError> {
        Ok(json!({ "kept": [], "doubted": [], "late": [], "parked": [], "ended": [] }))
    }

    /// The state is a list of what each event says.
    fn reduce(
        &self,
        mut state: Value,
        event: ModuleEvent<'_>,
        _: &RunState,
    ) -> Result<Value, ModuleError> {
        if let ModuleEvent::Decision { name, data, .. } = event {
            let list = state.get_mut(name).and_then(Value::as_array_mut);
            let list = list.ok_or_else(|| format!("{NAME} has no event {name}"))?;
            list.push(data.clone());
        }
        Ok(state)
    }
}

/// An input that came when no step waited for its kind.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Kept {
    pub input_id: String,
    pub kind: String,
    /// None where no event could hold it: the step that takes it gives null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub data: Option<Value>,
}

/// How a run was parked last.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Parked {
    pub problem: Problem,
    /// The `settledSeq` of the last step the function had been handed.
    #[serde(deserialize_with = "seq")]
    pub seen: u64,
    pub director_hash: String,
    /// The hash of the code the run last went on under, where that was
    /// another.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub was: Option<String>,
}

/// A whole number, of which the longest there is stands for any longer.
fn seq<'de, D: Deserializer<'de>>(held: D) -> Result<u64, D::Error> {
    let number = Value::deserialize(held)?;
    let long = || number.as_f64().filter(|n| n.fract() == 0.0 && *n >= 0.0);
    let seq = number.as_u64().or_else(|| long().map(|_| u64::MAX));
    seq.ok_or_else(|| serde::de::Error::custom("it is no whole number"))
}

/// The module's state, read once and then kept up to date.
#[derive(Clone, Debug, Default)]
pub(super) struct Held {
    /// What came when no step waited for its kind, and none has taken since.
    pub kept: VecDeque<Kept>,
    pub doubted: HashSet<String>,
    /// What a step gave once it was no longer waited for, `None` of what no
    /// event could hold.
    pub late: HashMap<String, Vec<Option<Value>>>,
    /// How often the run was parked.
    pub parks: usize,
    /// How it was last. None too where that cannot be read: its function is
    /// then tried again at once, and held against all of its log.
    pub parked: Option<Parked>,
    /// Why it was, which alone a reader is told.
    pub problem: Option<Problem>,
    /// Why the function is over.
    pub ended: Option<Failure>,
    /// What an event lacks that a reader needs of it. A decision takes that
    /// for one of its kind that says no more, and goes on: a run that failed
    /// for it would leave what it did, and nobody could stop or cancel it.
    pub unread: Option<Failure>,
}

impl Held {
    /// What `state` holds of the module for one who reads where the run
    /// stands, which it is refused without.
    ///
    /// # Errors
    ///
    /// As [`of`](Self::of), and when an event lacks what is read from it.
    pub fn of_a_workflow(state: &RunState) -> Result<Self, Failure> {
        if !state.declares(NAME) {
            let why = "no workflow decides this run";
            return Err(Failure::new("no-durable-module", why));
        }
        let held = Self::of(state)?;
        held.unread.clone().map_or(Ok(held), Err)
    }

    /// What `state` holds of the module: nothing in a run that a workflow
    /// takes over from another director.
    ///
    /// # Errors
    ///
    /// When it is of another version, or its values were erased.
    pub fn of(state: &RunState) -> Result<Self, Failure> {
        let Some(module) = state.modules.get(NAME) else {
            if state.declares(NAME) {
                let why = "the run was read without the module `durable`: hold workflow::module()";
                return Err(Failure::new("module-absent", why));
            }
            return Ok(Self::default());
        };
        if module.unread.is_some() {
            let why = format!(
                "the run declared a version of {NAME} that is not {VERSION}, the one read here: \
                 use a release of this crate that reads it"
            );
            return Err(Failure::new("module-version", why));
        }
        if module.absent {
            let why = "what the workflow kept in the log was erased, so nothing can tell";
            return Err(Failure::new("blobs-absent", why));
        }
        let mut held = Self::read(&module.state);
        if !held.kept.is_empty() {
            let steps = state.steps.values();
            let taken = steps.filter_map(|step| step.input_id.as_deref());
            let taken: HashSet<&str> = taken.collect();
            (held.kept).retain(|kept| !taken.contains(kept.input_id.as_str()));
        }
        Ok(held)
    }

    fn read(state: &Value) -> Self {
        #[cfg(test)]
        tests::READS.set(tests::READS.get() + 1);
        let list = |name: &str| state[name].as_array().into_iter().flatten();
        let mut late: HashMap<String, Vec<Option<Value>>> = HashMap::new();
        for gave in list("late") {
            if let Some(step) = gave["step"].as_str() {
                let outputs = late.entry(step.into()).or_default();
                outputs.push(gave.get("output").cloned());
            }
        }
        let mut unread = None;
        let doubted = list("doubted").filter_map(|doubt| {
            let step = doubt["step"].as_str();
            if step.is_none() {
                unread = Some(lacks("doubted", "it names no step"));
            }
            step.map(Into::into)
        });
        let doubted = doubted.collect();
        let mut problem = None;
        for held in list("parked") {
            problem = Problem::deserialize(&held["problem"])
                .map_err(|why| unread = Some(lacks("parked", &why.to_string())))
                .ok();
        }
        let parked = list("parked").next_back();
        let parked = parked.and_then(|park| Parked::deserialize(park).ok());
        let mut ended = None;
        for held in list("ended") {
            let error = error_of(&held["error"]).unwrap_or_else(|why| {
                let why = lacks("ended", &why.to_string());
                unread = Some(why.clone());
                why
            });
            ended.get_or_insert(error);
        }
        Self {
            kept: (list("kept").map(Kept::deserialize))
                .filter_map(Result::ok)
                .collect(),
            doubted,
            late,
            parks: list("parked").count(),
            parked,
            problem,
            ended,
            unread,
        }
    }

    /// The gate a parked run waits at: that of its last park, while it is
    /// open.
    pub fn parked_at(&self, state: &RunState) -> Option<Id> {
        let gate = changed_gate(self.parks);
        let mut gates = state.gates.iter().map(|open| &open.gate.gate_id);
        gates.find(|open| ***open == *gate).cloned()
    }
}

/// An error as an event of the module holds it, a key it does not know let
/// be.
fn error_of(held: &Value) -> Result<Failure, serde_json::Error> {
    let known = ["message", "code", "rule", "retryable", "retryAfterMs"];
    let fields = held.as_object().into_iter().flatten();
    let fields = fields.filter(|(key, _)| known.contains(&key.as_str()));
    let fields = fields.map(|(key, value)| (key.clone(), value.clone()));
    Failure::deserialize(Value::Object(fields.collect()))
}

/// The failure of a reader that finds an event of the module without what it
/// reads from it, for it can tell no part of what is recorded there from the
/// rest. It is that of a run too whose function ended so.
fn lacks(event: &str, why: &str) -> Failure {
    let why = format!(
        "the event {NAME}:{event} in the run's log cannot be read ({why}): look at the events \
         around it for what became of the run"
    );
    Failure::new("unread", why)
}

/// The steps ever in doubt, in the order they were, as the module's state
/// holds them.
pub(super) fn doubted(state: &Value) -> Vec<String> {
    let doubted = state["doubted"].as_array().into_iter().flatten();
    let steps = doubted.filter_map(|doubt| doubt["step"].as_str());
    steps.map(Into::into).collect()
}

/// Whether an attempt that failed so may have had its effect all the same,
/// where it has one.
pub(super) fn is_doubtful(why: &Failure) -> bool {
    matches!(
        why.code(),
        Some("timeout" | "interrupted" | "aborted" | "port-error")
    )
}

/// The longest a name may be that is a step's id as it is, which leaves room
/// for the ids made of it.
const LONGEST: usize = 80;

/// A step's id made of the name an author gave: the name where it can be
/// one, else a readable start of it and its hash.
pub(crate) fn step_name(name: &str) -> String {
    let fits = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let is_own = name.starts_with("undo-") || name.starts_with("durable-");
    let is_plain = name.len() <= LONGEST
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(fits);
    if is_plain && !is_own {
        return name.into();
    }
    let readable = name.chars().map(|c| if fits(c) { c } else { '_' });
    let readable: String = readable.take(61).collect();
    format!("x-{readable}_{}", fnv1a64(name))
}

/// The call of attempt `attempt` of a step.
pub(super) fn call_id(step: &str, attempt: u64) -> Id {
    id(&format!("{step}-{attempt}"))
}

/// The step and the attempt an id is made of, which ends with them: that of a
/// call, or of a timer without its first word.
pub(super) fn attempt_of(made: &str) -> Option<(&str, u64)> {
    let (step, nth) = made.rsplit_once('-')?;
    let attempt: u64 = nth.parse().ok()?;
    // `01` and `+1` read as one too.
    (attempt.to_string() == nth).then_some((step, attempt))
}

/// An id made of a step's. A step of an engine's is short enough for each of
/// them; a log may hold a longer one, whose ids are cut and hashed.
pub(super) fn id(made: &str) -> Id {
    safe_id(made)
}

/// The step that takes back the effect of `step`.
pub(crate) fn undo_id(step: &str) -> Id {
    id(&format!("undo-{step}"))
}

/// The step an undo is of, by its id.
pub(super) fn undone_by(undo: &str) -> Option<&str> {
    undo.strip_prefix("undo-")
}

pub(super) fn child_id(state: &RunState, step: &str, attempt: u64) -> Id {
    let run = state.status.run_id.as_deref().unwrap_or_default();
    child_run_id(run, step, attempt)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::time::Duration;

    use super::*;
    use crate::director::{Cause, Director};
    use crate::refs::json_ref;
    use crate::testing::TestRun;
    use crate::{Flow, ToolName, Workflow};

    thread_local! {
        /// How often the module's state was read.
        pub static READS: Cell<usize> = const { Cell::new(0) };
    }

    #[test]
    fn what_is_in_doubt_is_read_once_a_decision_however_many_steps_failed() {
        const SEND: ToolName<Value, ()> = ToolName::new("send");
        async fn sends(flow: Flow, (): ()) -> Result<(), Failure> {
            let send = |n: u32| {
                let send = flow.call_tool(SEND, &json!({ "n": n }));
                send.timeout(Duration::from_secs(1)).idempotent()
            };
            let gave = futures_util::future::join_all((0..50).map(send)).await;
            gave.into_iter().collect()
        }
        let sends = Workflow::new("t", "1", sends);
        let mut run = TestRun::start_beside(["send"], sends.clone(), ());
        for _ in 0..50 {
            run.tool_fails(SEND, Failure::new("interrupted", "it died"));
        }
        run.pass(Duration::from_secs(9));
        let doubted = Held::of(run.state()).unwrap().doubted;
        assert_eq!(doubted.len(), 50);
        let at = run.state().status.started_at.clone().unwrap();
        READS.set(0);
        sends.decide(run.state(), &Cause::Started { at }).unwrap();
        assert_eq!(READS.get(), 1);
    }

    #[test]
    fn a_record_reads_back() {
        let undo = json!({ "call": { "tool": "refund", "with": { "order": 7 } },
            "retry": { "attempts": 3, "backoffMs": 1000, "only": ["interrupted"] },
            "idempotent": true, "outputAs": "payment" });
        let record = json!({ "n": 2, "call": { "tool": "charge", "with": {} },
            "timeoutMs": 5000, "undo": undo });
        let read = Record::of("a", &json_ref(&record)).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), record);
        for asks in [
            json!({ "n": 1, "message": {} }),
            json!({ "n": 1, "gate": { "type": "answer", "request": null } }),
            json!({ "n": 3, "undo": { "step": "charge" }, "timeoutMs": 5000 }),
        ] {
            let read = Record::of("a", &json_ref(&asks)).unwrap();
            assert_eq!(serde_json::to_value(&read).unwrap(), asks);
        }
        for unread in [
            json!({ "n": 1 }),
            json!({ "n": 1, "now": {}, "message": {} }),
            json!({ "n": 1, "undo": { "step": 1 } }),
            json!({ "n": 1, "undo": ["charge"] }),
            json!({ "now": {} }),
            json!("now"),
        ] {
            assert!(Record::of("a", &json_ref(&unread)).is_none(), "{unread}");
        }
    }
}
