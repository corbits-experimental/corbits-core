//! A run's first append: whether a node may make it, and what it answers.

use std::collections::BTreeMap;
use std::num::NonZeroU64;

use serde::{Deserialize, Serialize};

use super::LeaseAnswer;
use crate::event::shapes::{present, Sigs, Trigger};
use crate::event::text::{NonEmpty, Principal};
use crate::event::{Id, Name, NewEvent};

/// A run an operator asks for. A key it does not declare is a newer
/// caller's, and ignored; a null is no value of one it does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct StartRequest {
    /// The director the run is decided by.
    pub director_ref: Name,
    /// What started it.
    pub trigger: Trigger,
    /// The build of the director it asks for.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub director_hash: Option<NonEmpty>,
    /// The pool it is placed in.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub pool: Option<Name>,
    /// How long it may wait for an executor before the node ends it.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub schedule_to_start_ms: Option<NonZeroU64>,
    /// Its id, or `None` for one the node mints.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub run_id: Option<Id>,
    /// Who the caller proved to be.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub principal: Option<Principal>,
    /// What the principal signed, a claim for a reader to check.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub sigs: Option<Sigs>,
    /// Labels to find it by, at most 16, none beginning `run.`.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub labels: Option<BTreeMap<String, String>>,
}

impl StartRequest {
    /// Asks for a run of `director_ref` started by `trigger`, all else left
    /// to the node.
    pub fn new(director_ref: Name, trigger: Trigger) -> Self {
        Self {
            director_ref,
            trigger,
            director_hash: None,
            pool: None,
            schedule_to_start_ms: None,
            run_id: None,
            principal: None,
            sigs: None,
            labels: None,
        }
    }
}

/// How a start or a fork came out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
#[must_use = "a run that was not started has no log, and nothing else says so"]
pub enum StartResult {
    /// The run has its log, and waits for an executor.
    Started,
    /// The run already had one. A start that is repeated ends here.
    Exists,
    /// Someone holds the run's lease, or has fenced its log with a newer
    /// one: it is being started or run. Try again.
    Busy,
    /// The run was deleted, and a run id is used once: start it under
    /// another.
    Deleted,
    /// Its first event would be over the size an event may be, as stored.
    /// Nothing was written, and no repeat helps.
    TooLarge,
    /// It names bytes the run does not hold. Nothing was written: put the
    /// bytes into the run first.
    BlobNotHeld,
}

/// Why a node made no first events.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirstRefusal {
    /// See [`StartResult::TooLarge`].
    TooLarge,
    /// See [`StartResult::BlobNotHeld`].
    BlobNotHeld,
}

impl From<FirstRefusal> for StartResult {
    fn from(why: FirstRefusal) -> Self {
        match why {
            FirstRefusal::TooLarge => Self::TooLarge,
            FirstRefusal::BlobNotHeld => Self::BlobNotHeld,
        }
    }
}

/// Whether the node gives its lease back as unfinished, so an executor
/// takes the run up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfinished {
    /// Unfinished.
    Yes,
    /// Finished: the run waits on nobody.
    No,
    /// Only when the append landed.
    IfLogged,
}

/// What a node read before the first append, and the events it made for
/// it, or why it made none.
#[derive(Clone, Debug)]
pub struct FirstFacts {
    /// How the lease answered.
    pub lease: LeaseAnswer,
    /// Whether the run had no log.
    pub fresh: bool,
    /// The events, `None` when the run was not one to make any for.
    pub first: Option<Result<Vec<NewEvent>, FirstRefusal>>,
}

/// What a node does about a first append.
#[derive(Clone, Debug, PartialEq)]
pub struct FirstVerdict {
    /// How it came out, once the append, if there is one, is in.
    pub answer: StartResult,
    /// The events to append at seq 0: refused there the start is `busy`,
    /// and `exists` when another log is found.
    pub append: Option<Vec<NewEvent>>,
    /// How the lease goes back, or `None` when the node holds none.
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
        Some(Err(why)) => answered(why.into(), Some(Unfinished::No)),
        Some(Ok(events)) => FirstVerdict {
            answer: StartResult::Started,
            append: Some(events),
            release: Some(Unfinished::IfLogged),
        },
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_null_is_no_value_of_a_key_a_request_may_leave_out() {
        let whole = json!({
            "directorRef": "demo", "trigger": { "type": "manual", "payload": null },
        });
        assert!(serde_json::from_value::<StartRequest>(whole.clone()).is_ok());
        for key in [
            "directorHash",
            "pool",
            "scheduleToStartMs",
            "runId",
            "principal",
            "sigs",
            "labels",
        ] {
            let mut request = whole.clone();
            request[key] = json!(null);
            assert!(
                serde_json::from_value::<StartRequest>(request).is_err(),
                "{key}"
            );
        }
    }
}
