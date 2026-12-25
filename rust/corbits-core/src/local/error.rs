//! What a runtime answers when it could not do what it was asked.

use std::fmt;
use std::time::Duration;

use crate::event::{Failure, Id};
use crate::executor::ExecutorError;
use crate::in_words::debug_in_words;
use crate::node::NodeError;
use crate::ports::PortError;
use crate::served::BuildError;
use crate::standing::FailedAt;
use crate::values::ValueError;

/// Why a runtime could not do what it was asked. A run that failed is no
/// error: its [`RunReport`](crate::RunReport) says so.
#[derive(Clone, thiserror::Error)]
#[non_exhaustive]
pub enum RuntimeError {
    /// The run, or the runtime, does not take it. The failure's code says
    /// why, such as `not-found` for a gate that is not open and `run-ended`.
    #[error("{0}")]
    Refused(Failure),
    /// It cannot be made, or cannot hold the director a run is started of.
    #[error(transparent)]
    Build(#[from] BuildError),
    /// A value does not go into the run, or come out of it, as its type.
    #[error(transparent)]
    Value(#[from] ValueError),
    /// The run whose output or gate was asked for failed, or is parked.
    #[error("the run failed: {0}")]
    Failed(Failure),
    /// A run failed, and at which step: told to
    /// [`on_problem`](super::LocalRuntimeBuilder::on_problem) as it is
    /// written.
    #[error(transparent)]
    FailedAt(Box<FailedAt>),
    /// The run whose output was asked for was cancelled.
    #[error("the run was cancelled")]
    Cancelled,
    /// No director this runtime holds decides the run, or one it started:
    /// give it to the builder. The run is left as it is, for a runtime that
    /// holds one, and is waited for through [`Runs::over`](crate::Runs::over)
    /// its stores. Of a
    /// run looked at through [`Runs`](crate::Runs), no worker ever took it.
    #[error("{}", unresolved(run_id, director, *waited))]
    Unresolved {
        /// The run.
        run_id: Id,
        /// Its director's ref.
        director: String,
        /// How long a caller who works on no run waited for one who does.
        waited: Option<Duration>,
    },
    /// Of a run looked at through [`Runs`](crate::Runs): something waits for a
    /// worker, a message say, and none that held the run before took it up. The
    /// run is as it was, and goes on once one does.
    #[error(
        "run {run_id} is decided by {director}, and no worker went on with it in {} s",
        waited.as_secs()
    )]
    Unheld {
        /// The run, or one it started.
        run_id: Id,
        /// Its director's ref.
        director: String,
        /// How long the caller waited for one.
        waited: Duration,
    },
    /// A store did not answer, or what it holds does not read. The run is
    /// as its log says, and the runtime goes on trying.
    #[error("{0}")]
    Store(String),
    /// What was given to
    /// [`on_event`](super::LocalRuntimeBuilder::on_event) panicked, with
    /// these words. The run goes on.
    #[error("on_event panicked: {0}")]
    Panicked(String),
    /// The runtime was shut down.
    #[error("the runtime was shut down")]
    Stopped,
}

debug_in_words!(RuntimeError);

fn unresolved(run_id: &Id, director: &str, waited: Option<Duration>) -> impl fmt::Display {
    match waited {
        None => format!(
            "run {run_id} is decided by {director}, which this runtime does not hold: \
             give it to the builder by `.director(..)`, or, where another runtime of the \
             same stores holds it, wait for the run by `Runs::over(stores)`"
        ),
        Some(waited) => format!(
            "run {run_id} is decided by {director}, and no worker took it in {} s",
            waited.as_secs()
        ),
    }
}

impl RuntimeError {
    /// The code of the failure behind it, such as `run-exists`, or of the
    /// run.
    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Refused(why) | Self::Failed(why) => why.code(),
            Self::FailedAt(failed) => failed.error.code(),
            _ => None,
        }
    }

    /// A store's trouble, with everything that caused it in words.
    pub(crate) fn store(error: &dyn std::error::Error) -> Self {
        Self::Store(Failure::caused_by("", error).message)
    }

    /// What the caller asked for is not something a run can take.
    pub(crate) fn invalid(why: &dyn std::error::Error) -> Self {
        Self::Refused(Failure::new("invalid-request", why.to_string()))
    }

    pub(super) fn no_such_run(run_id: &Id) -> Self {
        Self::Refused(Failure::new("no-such-run", format!("no run {run_id}")))
    }
}

impl From<NodeError> for RuntimeError {
    fn from(error: NodeError) -> Self {
        match error {
            NodeError::Refused(failure) => Self::Refused(failure),
            NodeError::Aborted => Self::Stopped,
            error => Self::store(&error),
        }
    }
}

impl From<ExecutorError> for RuntimeError {
    fn from(error: ExecutorError) -> Self {
        match error {
            ExecutorError::Stopped => Self::Stopped,
            error => Self::store(&error),
        }
    }
}

impl From<PortError> for RuntimeError {
    fn from(error: PortError) -> Self {
        Self::store(&error)
    }
}
