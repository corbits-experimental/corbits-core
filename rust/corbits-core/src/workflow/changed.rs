//! Whether a step the function begins is the one its run's log holds.

use std::error::Error;
use std::fmt;

use serde_json::{json, Value};

use super::format::{Problem, Record, What, Why};
use crate::event::{Failure, Id};
use crate::json::jcs;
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

/// What a step asks for, in the log and now.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct Asked {
    /// What the log's step asked for.
    pub was: Value,
    /// What the workflow's asks for.
    pub now: Value,
}

/// How a director does not fit a run: see
/// [`Director::fits`](crate::Director::fits).
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Misfit {
    /// A workflow does something else than the run's log says it did, and
    /// the run would be parked.
    #[non_exhaustive]
    Changed {
        /// What the log would say of it.
        problem: Problem,
        /// Where the step asks for something else, what it was and is: not
        /// known of a run that is parked already, for its log tells the
        /// problem alone.
        asked: Option<Box<Asked>>,
        /// Where it begins a step the log does not have, the one the log has
        /// there: known where `asked` is.
        instead: Option<String>,
    },
    /// A document has no place for what the run did, and the run would be
    /// parked.
    #[non_exhaustive]
    Steps {
        /// The hash of the version the run went on under.
        from: String,
        /// The steps the run did that the document does not have.
        gone: Vec<String>,
        /// The steps the run is in that are of another kind in the document.
        of_another_kind: Vec<String>,
    },
    /// The run cannot be read as a workflow's: see
    /// [`Reading::of`](super::Reading::of).
    Unread(Failure),
}

impl Misfit {
    /// What the log would say of it, of a workflow whose run could be read.
    pub fn problem(&self) -> Option<&Problem> {
        match self {
            Self::Changed { problem, .. } => Some(problem),
            Self::Steps { .. } | Self::Unread(_) => None,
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

impl fmt::Display for Misfit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unread(why) => write!(f, "the run cannot be read: {why}"),
            Self::Changed {
                problem,
                asked,
                instead,
            } => {
                if let (Why::Begins, Some(step), Some(instead)) =
                    (&problem.why, &problem.step, instead)
                {
                    return write!(
                        f,
                        "the workflow now begins step {step} where the log has step {instead}"
                    );
                }
                problem.fmt(f)?;
                match asked.as_deref() {
                    Some(Asked { was, now }) => write!(f, ": it was {was} and is now {now}"),
                    None => Ok(()),
                }
            }
            Self::Steps {
                gone,
                of_another_kind,
                ..
            } => {
                f.write_str("the document ")?;
                let (gone, others) = (gone.join(", "), of_another_kind.join(", "));
                match (&*gone, &*others) {
                    (gone, "") => write!(f, "no longer has {gone}, which the run did"),
                    ("", others) => write!(f, "has {others} as another kind"),
                    (gone, others) => write!(
                        f,
                        "no longer has {gone}, which the run did; it has {others} as another kind"
                    ),
                }
            }
        }
    }
}

impl Error for Misfit {}

/// What of a step must stay as the log has it. The policy around it may
/// change under a live run, and so may words for a model or a person, and
/// the length of a wait. A key of the log's that is not known here is no part
/// of it.
fn must_stay(what: &What) -> Value {
    match what {
        What::Call(call) => json!({ "call": call }),
        What::Op(op) => json!({ "op": op }),
        What::Child(child) => {
            let mut child = child.clone();
            child.hash = None;
            json!({ "child": child })
        }
        What::Prompt(prompt) => json!({ "prompt": { "about": prompt.about } }),
        What::Gate(gate) => json!({ "gate": { "type": gate.gate_type } }),
        What::Signal(signal) => json!({ "signal": signal }),
        What::Message => json!({ "message": {} }),
        What::Input(input) => json!({ "input": input }),
        What::Sleep(_) | What::Until(_) => json!({ "sleep": {} }),
        What::Now => json!({ "now": {} }),
        What::Undo(undo) => json!({ "undo": undo }),
        What::Stop => json!({ "stop": {} }),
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
