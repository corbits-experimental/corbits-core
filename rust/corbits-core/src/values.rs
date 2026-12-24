//! How an author's value goes into a log and comes out of one: as JSON whose
//! numbers a log holds, and with where in it the problem is.

use std::fmt;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Number, Value};

use crate::event::shapes::{Object, Ref};
use crate::in_words::debug_in_words;
use crate::refs::{json_ref, read_ref};

/// Why a value does not go into a run or come out of one as the type asked
/// for. It says what the value was of, and where in it the problem is.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{of}: {problem}")]
pub struct ValueError {
    of: String,
    problem: String,
}

debug_in_words!(ValueError);

impl ValueError {
    pub(crate) fn new(of: impl Into<String>, problem: impl fmt::Display) -> Self {
        let (of, problem) = (of.into(), problem.to_string());
        Self { of, problem }
    }
}

/// What a reply that is no value of the type asked for is refused as: not
/// `invalid-output`, which is the executor's to say.
pub(crate) const UNEXPECTED: &str = "unexpected-output";

/// The code of what fails since a person said no.
pub const DENIED: &str = "denied";

/// The last integer before which a double holds every one.
const MOST: u64 = 1 << 53;

/// Every number of a log is a double, so one that is none would change on
/// its way through it.
fn inexact(value: &Value) -> Option<&Number> {
    match value {
        Value::Number(n) => {
            let past = n.as_u64().is_some_and(|n| n > MOST)
                || n.as_i64().is_some_and(|n| n.unsigned_abs() > MOST);
            past.then_some(n)
        }
        Value::Array(items) => items.iter().find_map(inexact),
        Value::Object(fields) => fields.values().find_map(inexact),
        _ => None,
    }
}

/// `value` as the log will hold it, its keys sorted: a decision that is made
/// again must be the same, and each `HashMap` has an order of its own.
pub(crate) fn written<T: Serialize + ?Sized>(of: &str, value: &T) -> Result<Value, ValueError> {
    let mut value = serde_json::to_value(value).map_err(|error| ValueError::new(of, error))?;
    value.sort_all_objects();
    match inexact(&value) {
        None => Ok(value),
        Some(n) => {
            let problem = format!("{n} is past 2^53, where a log's numbers round: send it as text");
            Err(ValueError::new(of, problem))
        }
    }
}

/// `value` as an event holds it by reference: text as text, all else as JSON.
pub(crate) fn as_ref<T: Serialize + ?Sized>(of: &str, value: &T) -> Result<Ref, ValueError> {
    Ok(match written(of, value)? {
        Value::String(text) => Ref::text(&text),
        value => json_ref(&value),
    })
}

/// `value` as a `T`, or where in it the problem is.
pub(crate) fn read<T: DeserializeOwned>(of: &str, value: &Value) -> Result<T, ValueError> {
    serde_path_to_error::deserialize(value).map_err(|error| ValueError::new(of, error))
}

/// The arguments of a call as an `A`: none are `()` too.
pub(crate) fn read_arguments<A: DeserializeOwned>(
    of: &str,
    arguments: &Object,
) -> Result<A, ValueError> {
    let read_as = read(of, &Value::Object(arguments.clone()));
    if arguments.is_empty() {
        return read_as.or_else(|why| read(of, &Value::Null).map_err(|_| why));
    }
    read_as
}

/// The JSON in a text: the text as it is, or what the one fence it is put in
/// holds, as a model likes to answer.
pub(crate) fn json_in(text: &str) -> Option<Value> {
    let fenced = || {
        let inner = text.trim().strip_prefix("```")?.strip_suffix("```")?;
        let inner = inner.strip_prefix("json").unwrap_or(inner);
        serde_json::from_str(inner).ok()
    };
    serde_json::from_str(text).ok().or_else(fenced)
}

/// `value` as a `T`, or, for a text that is none, the [JSON in it](json_in): a
/// model and a tool that answer no object are recorded as text.
pub(crate) fn read_text<T: DeserializeOwned>(of: &str, value: &Value) -> Result<T, ValueError> {
    read(of, value).or_else(|no| match value {
        Value::String(text) => read(of, &json_in(text).ok_or(no)?),
        _ => Err(no),
    })
}

/// What a reference holds, as a `T`; one that is not there is `null`.
pub(crate) fn read_out<T: DeserializeOwned>(of: &str, held: Option<&Ref>) -> Result<T, ValueError> {
    let value = held.map_or(Ok(Value::Null), |held| read_ref(&held.reference));
    read(of, &value.map_err(|error| ValueError::new(of, error))?)
}
