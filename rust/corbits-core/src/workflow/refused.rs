//! What is refused where a function asks for it, since no log could hold it
//! or no undo could be sent it. The step is never begun, and the function has
//! the error at that place. A log's record that holds such a thing cannot be
//! read: no engine wrote it.

use std::borrow::Cow;

use serde_json::Value;

use super::format::{Record, Retry, What, STOP};
use crate::event::kind::awaits_input;
use crate::event::Failure;
use crate::time::is_day_and_hour;

/// A hundred years of 365 days, in milliseconds. A limit that hung on the
/// clock would refuse at a replay what it took at first.
const LONGEST: u64 = 3_153_600_000_000;
/// The longest wait before an attempt, in milliseconds.
const DAY: u64 = 86_400_000;
const MOST_ATTEMPTS: u64 = 1000;
/// The deepest a value given to a step may nest. An event has a bound of its
/// own, and what is sent lies within one.
pub(super) const DEEPEST: usize = 32;

/// An error of the function's own, at the step it asks for.
pub(super) fn refused(why: impl Into<String>) -> Failure {
    Failure::new("threw", why)
}

pub(super) fn not_whole() -> Failure {
    refused("a duration is one of whole milliseconds: leave out what is less than one")
}

/// Whether a value nests deeper than that, an empty array or object being 1.
pub(super) fn nests_deeper(value: &Value, than: usize) -> bool {
    fn fits(value: &Value, left: usize) -> bool {
        let mut within: Box<dyn Iterator<Item = &Value>> = match value {
            Value::Array(all) => Box::new(all.iter()),
            Value::Object(all) => Box::new(all.values()),
            _ => return true,
        };
        left > 0 && within.all(|one| fits(one, left - 1))
    }
    !fits(value, than)
}

/// What a tool, an op or a child is sent.
pub(super) fn with_of(what: &What) -> Option<Value> {
    match what {
        What::Call(call) => Some(Value::Object(call.with.clone())),
        What::Op(op) => op.with.clone(),
        What::Child(child) => child.with.clone(),
        _ => None,
    }
}

/// The value a step sends, or shows a person.
fn given(what: &What) -> Option<Cow<'_, Value>> {
    match what {
        What::Gate(gate) => gate.request.as_ref().map(Cow::Borrowed),
        What::Op(op) => op.with.as_ref().map(Cow::Borrowed),
        What::Child(child) => child.with.as_ref().map(Cow::Borrowed),
        what => with_of(what).map(Cow::Owned),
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
    match with_of(&undo.what) {
        Some(Value::Object(with)) if with.contains_key(key) => Err(refused(format!(
            "the undo's argument {key:?} is to be given its step's output, and holds a value already: leave it out, `null` too"
        ))),
        Some(Value::Object(_)) => Ok(()),
        _ => Err(refused(format!(
            "an undo given its step's output as {key:?} takes an object"
        ))),
    }
}
