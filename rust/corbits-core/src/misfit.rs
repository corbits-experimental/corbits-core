//! How a director does not fit a run whose log another version of it wrote.

use std::error::Error;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::event::shapes::present;
use crate::event::Failure;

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
    /// [`Reading::of`](crate::workflow::Reading::of).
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
    pub(crate) fn new(why: Why, step: &str) -> Self {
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
