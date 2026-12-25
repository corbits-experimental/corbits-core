//! The record each step has as the input of its `step.started`: what it is,
//! how it is read and written, and what none may hold.
//!
//! What no log could hold, or no undo could be sent, is refused where a
//! function asks for it. A log's record that holds such a thing cannot be
//! read: no engine wrote it.

use std::borrow::Cow;
use std::iter::once;

use serde::de::value::{MapAccessDeserializer, MapDeserializer};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use super::format::{undone_by, STOP, STOP_STEP};
use super::refused::{nests_deeper, refused, DEEPEST};
use crate::event::decision::GateType;
use crate::event::kind::awaits_input;
use crate::event::shapes::{present, InferenceSourceRef, Object, Ref};
use crate::event::Failure;
use crate::refs::read_ref;
use crate::time::is_day_and_hour;

/// A hundred years of 365 days, in milliseconds. A limit that hung on the
/// clock would refuse at a replay what it took at first.
const LONGEST: u64 = 3_153_600_000_000;
/// The longest wait before an attempt, in milliseconds.
const DAY: u64 = 86_400_000;
const MOST_ATTEMPTS: u64 = 1000;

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

/// What a step asks for, under the key a record has it by.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum What {
    Call(Call),
    Op(Op),
    Child(Child),
    Prompt(Prompt),
    Gate(Gate),
    Signal(Signal),
    Message {},
    Input(Input),
    Sleep(Sleep),
    Until(Until),
    Now {},
    /// The undo of a step the function no longer waits for.
    Undo(UndoOf),
    /// No function asks for this one: a stop is taken as it.
    Stop {},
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
        let asked = MapDeserializer::new(once((kind, asked)));
        Self::deserialize(MapAccessDeserializer::new(asked)).ok()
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
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    /// Its place among the steps the function began, from 1. No undo has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub n: Option<u64>,
    #[serde(flatten)]
    pub what: What,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry: Option<Retry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// A repeat does no harm, so what is in doubt may be done again.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub idempotent: bool,
    /// The record of the step that takes its effect back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo: Option<Box<Record>>,
    /// Of an undo alone: the argument that is given its step's output.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_as: Option<String>,
    /// Of an undo a log holds: all of it, with what this release does not
    /// know. It is made as it was asked for, whichever release does it.
    #[serde(skip)]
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

/// The value a step sends, or shows a person.
pub(super) fn given(what: &What) -> Option<Cow<'_, Value>> {
    match what {
        What::Call(call) => Some(Cow::Owned(Value::Object(call.with.clone()))),
        What::Op(op) => op.with.as_ref().map(Cow::Borrowed),
        What::Child(child) => child.with.as_ref().map(Cow::Borrowed),
        What::Gate(gate) => gate.request.as_ref().map(Cow::Borrowed),
        _ => None,
    }
}

fn check_retry(retry: &Retry) -> Result<(), Failure> {
    if !(1..=MOST_ATTEMPTS).contains(&retry.attempts) {
        return Err(refused("a step is tried 1 to 1000 times"));
    }
    if retry.backoff_ms.max(retry.max_backoff_ms.unwrap_or(0)) > DAY {
        return Err(refused("a retry waits for up to a day"));
    }
    Ok(())
}

/// Whether a log can hold the step.
pub(super) fn check_asked(record: &Record) -> Result<(), Failure> {
    let slept = match &record.what {
        What::Until(until) if !is_day_and_hour(&until.at) => {
            return Err(refused(format!("{} is no time there is", until.at)));
        }
        What::Input(input) if !awaits_input(&input.kind) || input.kind == STOP.kind() => {
            let why = format!("{} is no module's input a step can take", input.kind);
            return Err(refused(why));
        }
        What::Signal(signal) if signal.name == "input.message" || awaits_input(&signal.name) => {
            let why = format!("{} is the name of an input, and no signal's", signal.name);
            return Err(refused(why));
        }
        What::Sleep(sleep) => sleep.ms,
        _ => 0,
    };
    if given(&record.what).is_some_and(|value| nests_deeper(&value, DEEPEST)) {
        return Err(refused("a step's value nests at most 32 deep"));
    }
    if let Some(retry) = &record.retry {
        check_retry(retry)?;
    }
    let limit = record.timeout_ms;
    if slept.max(limit.unwrap_or_default()) > LONGEST || limit == Some(0) {
        return Err(refused(
            "a step waits for up to 100 years, and an attempt may take 1 ms at least",
        ));
    }
    Ok(())
}

/// Whether the undo can be sent its step's output. An argument the author set
/// already would pass for one.
pub(super) fn check_undo(undo: &Record) -> Result<(), Failure> {
    check_asked(undo)?;
    let Some(key) = &undo.output_as else {
        return Ok(());
    };
    if key.is_empty() {
        return Err(refused("the argument an undo is given has no name"));
    }
    match given(&undo.what).as_deref() {
        Some(Value::Object(with)) if with.contains_key(key) => Err(refused(format!(
            "the undo's argument {key:?} is to be given its step's output, and holds a value already: leave it out, `null` too"
        ))),
        Some(Value::Object(_)) => Ok(()),
        _ => Err(refused(format!(
            "an undo given its step's output as {key:?} takes an object"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::refs::json_ref;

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
