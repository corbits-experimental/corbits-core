//! Whether a step the function begins is the one its run's log holds.

use serde_json::{json, Value};

use super::record::{Record, What};
use crate::event::Id;
use crate::json::jcs;
use crate::misfit::{Asked, Misfit, Problem, Why};
use crate::refs::{json_ref, ref_value};

/// The function does not do what the log says it did.
#[derive(Debug)]
pub(super) struct Changed {
    pub problem: Problem,
    /// Of a step that asks for something else.
    pub asked: Option<Box<Asked>>,
    /// Of a step the log does not have: the one it has there.
    pub instead: Option<String>,
}

impl Changed {
    pub fn new(why: Why, step: &str) -> Self {
        Problem::new(why, step).into()
    }

    /// The function begins `step` where the log has another.
    pub fn begins(step: &str, instead: Option<&Id>) -> Self {
        Self {
            instead: instead.map(Id::to_string),
            ..Self::new(Why::Begins, step)
        }
    }
}

impl From<Problem> for Changed {
    fn from(problem: Problem) -> Self {
        Self {
            problem,
            asked: None,
            instead: None,
        }
    }
}

impl From<Changed> for Misfit {
    fn from(changed: Changed) -> Self {
        Self::Changed {
            problem: changed.problem,
            asked: changed.asked,
            instead: changed.instead,
        }
    }
}

/// What of a step must stay as the log has it. The policy around it may
/// change under a live run, and so may words for a model or a person, and
/// the length of a wait. A key of the log's that is not known here is no part
/// of it.
fn must_stay(what: &What) -> Value {
    match what {
        What::Child(child) => {
            let mut child = child.clone();
            child.hash = None;
            json!({ "child": child })
        }
        What::Prompt(prompt) => json!({ "prompt": { "about": prompt.about } }),
        What::Gate(gate) => json!({ "gate": { "type": gate.gate_type } }),
        What::Sleep(_) | What::Until(_) => json!({ "sleep": {} }),
        same => json!(same),
    }
}

/// What two steps ask for, where that is not the same.
fn differ(held: &What, now: &What) -> Option<Asked> {
    // Nearly always it is the very same, which is cheap to tell.
    if held == now {
        return None;
    }
    let (was, now) = (must_stay(held), must_stay(now));
    // As JSON values: 1 and 1.0 are one number.
    let written = |value: &Value| jcs(&ref_value(&json_ref(value)));
    (written(&was) != written(&now)).then_some(Asked { was, now })
}

/// Holds what the function asks for `now` against the log's step.
pub(super) fn check(step: &str, held: &Record, now: &What) -> Result<(), Changed> {
    differ(&held.what, now).map_or(Ok(()), |asked| {
        Err(Changed {
            problem: Problem::new(Why::Asks, step),
            asked: Some(Box::new(asked)),
            instead: None,
        })
    })
}

/// Whether two steps, or two undos, ask for the same: an undo under the same
/// argument for its step's output.
pub(super) fn is_same(held: &Record, now: &Record) -> bool {
    held.output_as == now.output_as && differ(&held.what, &now.what).is_none()
}
