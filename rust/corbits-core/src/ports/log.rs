//! What a log store decides of an append, apart from how it keeps the log.
//! A store of your own checks a request with [`check_append`], then writes
//! it unless [`append_verdict`] says otherwise.

use serde_json::Value;

use super::{AppendError, AppendRequest, AppendResult};
use crate::blobs::spill::MAX_EVENT_BYTES;
use crate::blobs::stored_form;
use crate::event::issues::Issues;
use crate::event::parse_new_event;
use crate::json::{jcs_bytes, to_json};
use crate::wire_shapes::lenient;

/// Why an event is not one a store keeps: over the size an event may be,
/// or not in its stored form.
fn unstorable(event: &Value) -> Option<String> {
    let bytes = jcs_bytes(event);
    if bytes > MAX_EVENT_BYTES {
        return Some(format!(
            "{bytes} bytes, over the {MAX_EVENT_BYTES} an event may be"
        ));
    }
    stored_form(event)
}

/// An append a remote executor sent, read and checked by [`check_append`].
pub fn parse_append(request: &Value) -> Result<AppendRequest, Issues> {
    let read = lenient(request.clone())?;
    check_append(&read)?;
    Ok(read)
}

/// Whether a store may take an append: its lease is at least 1, one of
/// events names its `expected_seq`, and every event is of the run it names,
/// in its stored form and no larger than an event may be.
pub fn check_append(request: &AppendRequest) -> Result<(), Issues> {
    let issue = |issue: String| Err(Issues::from(issue));
    if request.lease == 0 {
        return issue("a lease is numbered from 1".into());
    }
    if !request.events.is_empty() && request.expected_seq.is_none() {
        return issue("an append of events names its expectedSeq".into());
    }
    for (i, event) in request.events.iter().enumerate() {
        if event.run_id != request.run_id {
            return issue(format!("events[{i}] is of run {}", event.run_id));
        }
        let stored = to_json(event);
        if let Some(why) = unstorable(&stored) {
            return issue(format!("events[{i}]: {why}"));
        }
        // A typed event can hold what no reader of the log takes back.
        if let Err(error) = parse_new_event(stored) {
            return issue(format!("events[{i}]: {error}"));
        }
    }
    Ok(())
}

/// What the store holds of the run.
pub struct LogFacts<'a> {
    /// The `seq` of its last event, 0 for none.
    pub head: u64,
    /// The highest lease that has appended to it.
    pub current: Option<u64>,
    /// The `seq` of the event with an id, if the log holds one.
    pub placed: &'a dyn Fn(&str) -> Option<u64>,
}

/// The answer to an append the store does not write, or `None` for one it
/// writes. A batch already there whole is a retry, answered as it was
/// before anything else is judged. A store judges and writes as one step.
pub fn append_verdict(facts: &LogFacts, request: &AppendRequest) -> Option<AppendResult> {
    let expected = request.expected_seq.unwrap_or(0);
    let ids = || request.events.iter().map(|event| event.id.as_str());
    let there = |(after, id): (u64, &str)| {
        let seq = expected.checked_add(after);
        seq.is_some() && (facts.placed)(id) == seq
    };
    if !request.events.is_empty() && (1..).zip(ids()).all(there) {
        return Some(AppendResult::Ok {
            head: facts.head,
            owed: false,
        });
    }
    let error = if facts.current.is_some_and(|held| request.lease < held) {
        AppendError::LeaseLost
    } else if request.events.is_empty() {
        return None;
    } else if expected != facts.head {
        AppendError::SequenceConflict
    } else {
        let mut seen = std::collections::HashSet::new();
        if ids().all(|id| (facts.placed)(id).is_none() && seen.insert(id)) {
            return None;
        }
        AppendError::DuplicateEvent
    };
    Some(AppendResult::Err(error))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::integrity::SealingLog;
    use crate::integrity_sha256::Sha256Scheme;
    use crate::ports::memory::MemoryLogStore;
    use crate::ports::{LogStore, ReadRequest};

    fn starting(payload: &Value) -> Value {
        let trigger = json!({ "type": "t", "payload": payload });
        json!({ "runId": "run-1", "expectedSeq": 0, "lease": 1, "events": [{
            "v": 1, "runId": "run-1", "id": "e1", "at": "2026-01-01T00:00:00.000Z",
            "actor": { "executorId": "a", "lease": 1 }, "kind": "run.started",
            "data": { "directorRef": "d", "trigger": trigger },
        }] })
    }

    #[tokio::test]
    async fn a_payload_past_the_safe_integers_is_taken_and_sealed() {
        for number in [json!(9_007_199_254_740_993_u64), json!(1e18)] {
            let request = parse_append(&starting(&number)).unwrap();
            let run_id = request.run_id.clone();
            let scheme = Arc::new(Sha256Scheme::default());
            let log = SealingLog::new(MemoryLogStore::new(), scheme);
            log.append(request).await.unwrap().into_result().unwrap();
            let stored = log.read(ReadRequest::new(run_id)).await.unwrap();
            assert!(stored[0].prev.is_some(), "{number}");
        }
    }

    #[test]
    fn an_append_no_store_may_take_is_refused() {
        let with = |key: &str, value: Value| {
            let mut request = starting(&json!(1));
            request[key] = value;
            parse_append(&request).is_ok()
        };
        assert!(with("lease", json!(2)));
        assert!(!with("lease", json!(0)));
        assert!(!with("runId", json!("run-2")));
        assert!(!with("expectedSeq", json!(null)));
        let mut unplaced: AppendRequest = lenient(starting(&json!(1))).unwrap();
        unplaced.expected_seq = None;
        assert!(check_append(&unplaced).is_err());
    }

    #[test]
    fn an_append_after_the_last_seq_there_can_be_is_a_conflict() {
        let mut request = parse_append(&starting(&json!(1))).unwrap();
        request.expected_seq = Some(u64::MAX);
        let facts = LogFacts {
            head: 0,
            current: None,
            placed: &|_| None,
        };
        assert_eq!(
            append_verdict(&facts, &request),
            Some(AppendResult::Err(AppendError::SequenceConflict))
        );
    }
}
