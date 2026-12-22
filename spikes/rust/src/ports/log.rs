//! What a log store decides of an append (§4.1), apart from how it keeps
//! the log.

use serde_json::Value;

use super::{AppendError, AppendResult};
use crate::blobs::spill::MAX_EVENT_BYTES;
use crate::blobs::stored_form;
use crate::json::jcs_bytes;
use crate::wire_shapes::{keys, lenient, AppendRequest};

/// Why an event is not one a store keeps: over the size an event may be,
/// or not in its stored form.
pub fn unstorable(event: &Value) -> Option<String> {
    let bytes = jcs_bytes(event);
    if bytes > MAX_EVENT_BYTES {
        return Some(format!(
            "{bytes} bytes, over the {MAX_EVENT_BYTES} an event may be"
        ));
    }
    stored_form(event)
}

/// `parseAppendRequest`: the request as a store takes it, every event
/// checked, of the run it names and in its stored form.
pub fn parse_append(request: &Value) -> Result<AppendRequest, String> {
    let read: AppendRequest = lenient(request.clone(), keys::APPEND)?;
    if !read.events.is_empty() && read.expected_seq.is_none() {
        return Err("an append of events names its expectedSeq".into());
    }
    let events = request["events"].as_array().into_iter().flatten();
    for (i, (event, value)) in read.events.iter().zip(events).enumerate() {
        if event.run_id != read.run_id {
            return Err(format!("events[{i}] is of run {}", event.run_id));
        }
        if let Some(why) = unstorable(value) {
            return Err(format!("events[{i}]: {why}"));
        }
    }
    Ok(read)
}

/// What the store holds of the run: its head, the highest lease that has
/// appended, and where an event id is.
pub struct LogFacts<'a> {
    pub head: u64,
    pub current: Option<u64>,
    pub placed: &'a dyn Fn(&str) -> Option<u64>,
}

/// The answer to an append the store does not write, or `None` for one it
/// writes. A batch already there whole is a retry, answered as it was
/// before anything else is judged.
pub fn append_verdict(facts: &LogFacts, request: &AppendRequest) -> Option<AppendResult> {
    let expected = request.expected_seq.unwrap_or(0);
    let ids = || request.events.iter().map(|event| event.id.as_str());
    let there = |(id, seq): (&str, u64)| (facts.placed)(id) == Some(seq);
    if !request.events.is_empty() && ids().zip(expected + 1..).all(there) {
        return Some(AppendResult::Ok {
            head: facts.head,
            owed: false,
        });
    }
    let error = if facts.current.is_some_and(|held| request.lease.get() < held) {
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
