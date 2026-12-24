//! A run whose work no executor took in time (§3.1): when the node ends it,
//! and what it does with the inputs left.

use serde_json::{json, Value};

use crate::blobs::value_entries;
use crate::child::is_unrecorded;
use crate::event::{Failure, InputId, NewInput};
use crate::json::object;
use crate::state::RunState;

pub use crate::transition::UNSERVED_CODES;

/// How long a cancelled run waits for an executor when its start bounds
/// nothing.
const CANCEL_SCHEDULE_TO_START_MS: i64 = 5_000;

/// How long work of a run has waited, on the clock of the store that says
/// so.
#[derive(Clone, Copy, Debug)]
pub struct Waited {
    /// In milliseconds.
    pub waited_ms: i64,
}

/// What a node saw of a run: whether its lease is held, how long it has
/// been abandoned and has had inputs waiting, and those inputs when read.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    /// Whether an executor holds it, so its work waits on nobody.
    pub held: bool,
    /// Since its lease ran out or was given back unfinished.
    pub abandoned: Option<Waited>,
    /// Since the oldest input it is owed fell due.
    pub waiting: Option<Waited>,
    /// The inputs due, or `None` when they were not read.
    pub inputs: Option<Vec<NewInput>>,
}

/// What the node appends, each a `kind` and `data`, and the ids it acks.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UnservedVerdict {
    /// The events to append, each as `{ kind, data }`.
    pub append: Vec<Value>,
    /// The inputs to take out of the queue once they are in.
    pub ack: Vec<InputId>,
}

/// The `input.refused` that records an input the run did not take, as
/// `{ kind, data }`.
pub fn refused_input(input: &NewInput, failure: &Failure) -> Value {
    let data = object([
        ("inputId", Some(json!(input.input_id()))),
        ("kind", Some(json!(input.kind()))),
        (
            "code",
            Some(json!(failure.code().unwrap_or("invalid-input"))),
        ),
        ("rule", failure.rule.as_ref().map(|rule| json!(rule))),
        ("message", Some(json!(failure.message))),
    ]);
    json!({ "kind": "input.refused", "data": data })
}

fn bound_of(state: &RunState, inputs: &[NewInput]) -> Option<i64> {
    let stated = state.status.schedule_to_start_ms;
    let cancelled = || {
        let mut inputs = inputs.iter();
        inputs.any(|input| input.kind() == "input.cancel" && !is_unrecorded(state, input))
    };
    match stated {
        Some(ms) => i64::try_from(ms).ok(),
        None => cancelled().then_some(CANCEL_SCHEDULE_TO_START_MS),
    }
}

/// How long work of the run has waited for an executor, or `None` when
/// none does.
fn waited_ms(state: &RunState, seen: &Seen) -> Option<i64> {
    if seen.held {
        return None;
    }
    let unled = !state.is_terminal() && (state.head == 1 || !state.in_flight.is_empty());
    let queued = (seen.inputs.as_ref())
        .is_none_or(|inputs| inputs.iter().any(|input| !is_unrecorded(state, input)));
    let abandoned = seen.abandoned.filter(|_| unled);
    let waiting = seen.waiting.filter(|_| queued);
    let waits = [abandoned, waiting].into_iter().flatten();
    waits.map(|waited| waited.waited_ms).max()
}

/// The time left before the node ends the run: none left at 0 or below,
/// and `None` for a run nothing bounds.
pub fn unserved_due_in_ms(state: &RunState, seen: &Seen) -> Option<i64> {
    let bound = bound_of(state, seen.inputs.as_deref().unwrap_or_default())?;
    Some(bound - waited_ms(state, seen)?)
}

/// What the node does about a run no executor holds: ack the inputs that
/// leave no record, and once its time is up end it, refusing the rest.
pub fn unserved_verdict(state: &RunState, seen: &Seen) -> UnservedVerdict {
    if seen.held {
        return UnservedVerdict::default();
    }
    let inputs = seen.inputs.as_deref().unwrap_or_default();
    let ids = |inputs: Vec<&NewInput>| -> Vec<InputId> {
        inputs.iter().map(|i| i.input_id().clone()).collect()
    };
    let (unrecorded, taken): (Vec<&NewInput>, Vec<_>) =
        inputs.iter().partition(|input| is_unrecorded(state, input));
    let due = unserved_due_in_ms(state, seen).is_some_and(|ms| ms <= 0);
    let (true, Some(bound)) = (due, bound_of(state, inputs)) else {
        return UnservedVerdict {
            append: Vec::new(),
            ack: ids(unrecorded),
        };
    };
    let run_id = state.status.run_id.as_ref().map_or("", |id| id.as_str());
    let ended = state.is_terminal();
    // A cancel that is none cannot be recorded as one, whoever queued it: it
    // is refused with the rest, and does not keep the run from ending.
    let cancels = |input: &NewInput| input.kind() == "input.cancel" && input.payload().is_ok();
    let cancel = taken.iter().position(|input| !ended && cancels(input));
    let mut append = Vec::new();
    if let Some(at) = cancel {
        append.push(taken[at].as_value().clone());
        append.push(json!({ "kind": "run.cancelled", "data": {} }));
    } else if !ended {
        let code = UNSERVED_CODES[usize::from(state.head != 1)];
        let message = format!("no executor took up run {run_id}'s work within {bound} ms");
        let error = Failure::new(code, message);
        append.push(json!({ "kind": "run.failed", "data": { "error": error } }));
    }
    let over = Failure::new("run-ended", format!("run {run_id} has ended"));
    let refused = taken.iter().enumerate();
    append.extend(
        refused
            .filter(|(at, input)| Some(*at) != cancel && input.kind() != "input.timer")
            .map(|(_, input)| refused_input(input, &over)),
    );
    UnservedVerdict {
        append,
        ack: ids(inputs.iter().collect()),
    }
}

/// The blobs of the inputs a verdict refuses, whose values no event names.
pub fn refused_spills(verdict: &UnservedVerdict, inputs: &[NewInput]) -> Vec<String> {
    let refused = |input: &&NewInput| {
        let id = input.input_id().as_str();
        let mut records = verdict.append.iter();
        records.any(|event| event["kind"] == "input.refused" && event["data"]["inputId"] == id)
    };
    let mut blobs: Vec<String> = Vec::new();
    for input in inputs.iter().filter(refused) {
        for entry in value_entries(input.as_value()) {
            if !blobs.contains(&entry.blob.to_string()) {
                blobs.push(entry.blob.to_string());
            }
        }
    }
    blobs
}
