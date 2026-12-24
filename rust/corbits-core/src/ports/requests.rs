//! What each store is asked. Every request reads from the JSON a remote
//! executor sends, where a key it does not declare is a newer caller's and
//! is ignored; [`lenient`](crate::wire_shapes::lenient) reads one so.

use std::num::NonZeroU64;

use serde::{Deserialize, Deserializer, Serialize};

use crate::event::number;
use crate::event::text::Labels;
use crate::event::{Id, InputId, Name, NewEvent};

/// Reads the value of an optional key that is there: a null is no value of
/// its shape, not an absent key.
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

fn flag<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    bool::deserialize(deserializer)
}

/// Events to append to a run, or none: an append of no events is a fence,
/// after which no lower lease appends.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct AppendRequest {
    /// The run every event is of.
    pub run_id: Id,
    /// The head the log is expected to have. An append of events names it.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub expected_seq: Option<u64>,
    /// The lease appended under, at least 1.
    #[serde(deserialize_with = "number::lease")]
    pub lease: u64,
    /// The events, in order. The store gives each its `seq`.
    pub events: Vec<NewEvent>,
}

impl AppendRequest {
    /// Appends `events` after `expected_seq`.
    pub fn new(run_id: Id, lease: u64, expected_seq: u64, events: Vec<NewEvent>) -> Self {
        Self {
            expected_seq: Some(expected_seq),
            events,
            ..Self::fence(run_id, lease)
        }
    }

    /// Appends nothing, and keeps every lower lease from appending.
    pub fn fence(run_id: Id, lease: u64) -> Self {
        Self {
            run_id,
            expected_seq: None,
            lease,
            events: Vec::new(),
        }
    }
}

/// A read of a run's log: whole, unless it is told where to start or how
/// much to answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ReadRequest {
    /// The run whose log is read.
    pub run_id: Id,
    /// The first `seq` to answer.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub from_seq: Option<NonZeroU64>,
    /// The most events to answer.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub limit: Option<u64>,
    /// The most bytes of canonical JSON the events may come to together.
    /// The first event is answered whatever its size.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_bytes: Option<NonZeroU64>,
}

impl ReadRequest {
    /// Reads the run's whole log.
    pub fn new(run_id: Id) -> Self {
        Self {
            run_id,
            from_seq: None,
            limit: None,
            max_bytes: None,
        }
    }

    /// Starts at `seq`.
    #[must_use]
    pub fn from_seq(mut self, seq: NonZeroU64) -> Self {
        self.from_seq = Some(seq);
        self
    }

    /// Answers at most `events` events.
    #[must_use]
    pub fn limit(mut self, events: u64) -> Self {
        self.limit = Some(events);
        self
    }

    /// Answers at most `bytes` bytes of events, but never none for that.
    #[must_use]
    pub fn max_bytes(mut self, bytes: NonZeroU64) -> Self {
        self.max_bytes = Some(bytes);
        self
    }
}

/// A listing of runs by when their logs last changed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[non_exhaustive]
pub struct ListRunsRequest {
    /// Where to go on from: the `cursor` of an earlier page.
    #[serde(deserialize_with = "given", skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    /// The most runs to answer.
    #[serde(deserialize_with = "given", skip_serializing_if = "Option::is_none")]
    pub limit: Option<NonZeroU64>,
    /// Only runs that have not ended.
    #[serde(deserialize_with = "flag", skip_serializing_if = "std::ops::Not::not")]
    pub live: bool,
    /// The run changed last first, not the one changed first.
    #[serde(deserialize_with = "flag", skip_serializing_if = "std::ops::Not::not")]
    pub newest: bool,
    /// Only runs started with every one of these.
    #[serde(deserialize_with = "given", skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
}

/// An executor asking for a run's lease.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct AcquireRequest {
    /// The run to hold.
    pub run_id: Id,
    /// Who is to hold it.
    pub executor_id: Name,
    /// How long the lease lasts unless it is renewed.
    pub ttl_ms: NonZeroU64,
}

impl AcquireRequest {
    /// Asks for the lease of `run_id`, to last `ttl_ms`.
    pub fn new(run_id: Id, executor_id: Name, ttl_ms: NonZeroU64) -> Self {
        Self {
            run_id,
            executor_id,
            ttl_ms,
        }
    }
}

/// A holder asking to keep its lease.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct RenewRequest {
    /// The run held.
    pub run_id: Id,
    /// The lease held, at least 1.
    #[serde(deserialize_with = "number::lease")]
    pub lease: u64,
    /// How long the lease lasts from now.
    pub ttl_ms: NonZeroU64,
}

impl RenewRequest {
    /// Asks that `lease` last `ttl_ms` from now.
    pub fn new(run_id: Id, lease: u64, ttl_ms: NonZeroU64) -> Self {
        Self {
            run_id,
            lease,
            ttl_ms,
        }
    }
}

/// A holder giving its lease back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ReleaseRequest {
    /// The run held.
    pub run_id: Id,
    /// The lease held, at least 1.
    #[serde(deserialize_with = "number::lease")]
    pub lease: u64,
    /// The run has work left: it is abandoned from now on, until someone
    /// takes it up.
    #[serde(
        default,
        deserialize_with = "flag",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub unfinished: bool,
    /// The run's id is never leased again: a node deletes the run. No
    /// executor asks this.
    #[serde(
        default,
        deserialize_with = "flag",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub retire: bool,
}

impl ReleaseRequest {
    /// Gives `lease` back with nothing left to do.
    pub fn new(run_id: Id, lease: u64) -> Self {
        Self {
            run_id,
            lease,
            unfinished: false,
            retire: false,
        }
    }

    /// Whether the run has work left.
    #[must_use]
    pub fn unfinished(mut self, unfinished: bool) -> Self {
        self.unfinished = unfinished;
        self
    }

    /// Whether the run's id is never to be leased again.
    #[must_use]
    pub fn retire(mut self, retire: bool) -> Self {
        self.retire = retire;
        self
    }
}

/// A listing of the runs that wait: for an executor to take them up, of a
/// lease, or for one to take their inputs, of an inbox.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct WaitingRequest {
    /// The most runs to answer.
    pub limit: NonZeroU64,
    /// This run alone, if it waits.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub run_id: Option<Id>,
}

impl WaitingRequest {
    /// Asks for at most `limit` runs.
    pub fn new(limit: NonZeroU64) -> Self {
        Self {
            limit,
            run_id: None,
        }
    }

    /// Asks whether this run waits.
    pub fn only(run_id: Id) -> Self {
        Self {
            limit: NonZeroU64::MIN,
            run_id: Some(run_id),
        }
    }
}

/// An executor asking for a run's inputs that are due.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct PullRequest {
    /// The run whose inputs are pulled.
    pub run_id: Id,
    /// The most inputs to answer.
    pub max: NonZeroU64,
    /// How long to wait for an input when none is due. Answered at once
    /// when absent.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub wait_ms: Option<u64>,
    /// The most bytes of canonical JSON the inputs may come to together.
    /// The first input is answered whatever its size.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    pub max_bytes: Option<NonZeroU64>,
}

impl PullRequest {
    /// Asks for at most `max` inputs, and does not wait for one.
    pub fn new(run_id: Id, max: NonZeroU64) -> Self {
        Self {
            run_id,
            max,
            wait_ms: None,
            max_bytes: None,
        }
    }

    /// Waits up to `ms` for an input when none is due.
    #[must_use]
    pub fn wait_ms(mut self, ms: u64) -> Self {
        self.wait_ms = Some(ms);
        self
    }

    /// Answers at most `bytes` bytes of inputs, but never none for that.
    #[must_use]
    pub fn max_bytes(mut self, bytes: NonZeroU64) -> Self {
        self.max_bytes = Some(bytes);
        self
    }
}

/// An executor saying which inputs the run's log now holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct AckRequest {
    /// The run the inputs were pulled for.
    pub run_id: Id,
    /// The inputs that need no delivering again.
    #[serde(deserialize_with = "input_ids")]
    pub input_ids: Vec<InputId>,
}

impl AckRequest {
    /// Acknowledges these inputs of `run_id`.
    pub fn new(run_id: Id, input_ids: Vec<InputId>) -> Self {
        Self { run_id, input_ids }
    }
}

/// Any strings are taken: one that is no input's id acks nothing, as an id
/// that is not queued does.
fn input_ids<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<InputId>, D::Error> {
    let ids = Vec::<String>::deserialize(deserializer)?;
    Ok(ids
        .into_iter()
        .filter_map(|id| InputId::new(id).ok())
        .collect())
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::json::to_json;
    use crate::wire_shapes::lenient;

    fn reads<T: serde::de::DeserializeOwned>(value: Value) -> bool {
        lenient::<T>(value).is_ok()
    }

    #[test]
    fn a_newer_callers_key_is_ignored_and_a_null_is_no_absent_key() {
        assert!(reads::<ReadRequest>(json!({ "runId": "r", "new": null })));
        for key in ["fromSeq", "limit", "maxBytes"] {
            assert!(!reads::<ReadRequest>(json!({ "runId": "r", key: null })));
        }
        let release =
            |unfinished: Value| json!({ "runId": "r", "lease": 1, "unfinished": unfinished });
        assert!(reads::<ReleaseRequest>(release(json!(false))));
        assert!(!reads::<ReleaseRequest>(release(json!(null))));
        assert!(!reads::<ReadRequest>(json!(["r"])));
    }

    #[test]
    fn a_count_that_starts_at_one_is_not_zero() {
        assert!(!reads::<ReadRequest>(json!({ "runId": "r", "fromSeq": 0 })));
        assert!(!reads::<PullRequest>(json!({ "runId": "r", "max": 0 })));
        assert!(!reads::<RenewRequest>(
            json!({ "runId": "r", "lease": 0, "ttlMs": 1 })
        ));
        assert!(!reads::<AcquireRequest>(
            json!({ "runId": "r", "executorId": "e", "ttlMs": 0 })
        ));
    }

    #[test]
    fn a_byte_bound_goes_over_the_wire() {
        let run_id = Id::new("r").unwrap();
        let bytes = NonZeroU64::new(9).unwrap();
        let read = ReadRequest::new(run_id.clone()).max_bytes(bytes);
        assert_eq!(to_json(&read), json!({ "runId": "r", "maxBytes": 9 }));
        let pull = PullRequest::new(run_id, NonZeroU64::MIN).max_bytes(bytes);
        assert_eq!(
            to_json(&pull),
            json!({ "runId": "r", "max": 1, "maxBytes": 9 })
        );
    }

    #[test]
    fn an_ack_takes_any_string() {
        let ack = json!({ "runId": "r", "inputIds": ["", "i"] });
        let ack: AckRequest = lenient(ack).unwrap();
        assert_eq!(ack.input_ids, [InputId::new("i").unwrap()]);
    }
}
