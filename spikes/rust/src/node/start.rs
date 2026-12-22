//! A run's first append: whether a node may make it, and what it answers.

use serde::Serialize;

use super::LeaseAnswer;
use crate::event::NewEvent;

/// How a start or a fork came out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StartResult {
    Started,
    Exists,
    Busy,
    Deleted,
    TooLarge,
    BlobNotHeld,
}

/// Whether the node gives its lease back as unfinished, so an executor
/// takes the run up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfinished {
    Yes,
    No,
    /// Only when the append landed.
    IfLogged,
}

/// What a node read before the first append, and the events it made for
/// it, or why it made none.
#[derive(Clone, Debug)]
pub struct FirstFacts {
    pub lease: LeaseAnswer,
    pub fresh: bool,
    pub first: Option<Result<Vec<NewEvent>, StartResult>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FirstVerdict {
    pub answer: StartResult,
    /// The events to append at seq 0: refused there the start is `busy`,
    /// and `exists` when another log is found.
    pub append: Option<Vec<NewEvent>>,
    pub release: Option<Unfinished>,
}

/// The verdict on a first append. A start refuses a run that has a log; a
/// fork appends over one, so its own retry finds its events there.
pub fn first_verdict(facts: FirstFacts, refuse_logged: bool) -> FirstVerdict {
    let answered = |answer, release| FirstVerdict {
        answer,
        append: None,
        release,
    };
    match facts.lease {
        LeaseAnswer::Busy => return answered(StartResult::Busy, None),
        LeaseAnswer::Retired => return answered(StartResult::Deleted, None),
        LeaseAnswer::Held(_) => {}
    }
    if refuse_logged && !facts.fresh {
        return answered(StartResult::Exists, Some(Unfinished::Yes));
    }
    match facts.first {
        None => answered(StartResult::Busy, None),
        Some(Err(why)) => answered(why, Some(Unfinished::No)),
        Some(Ok(events)) => FirstVerdict {
            answer: StartResult::Started,
            append: Some(events),
            release: Some(Unfinished::IfLogged),
        },
    }
}
