//! Values leaving their events for blobs, and coming back (§3.7).

use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;

use serde_json::{json, Value};

use super::bytes::{listing_bytes, unheld_bytes};
use super::store::{blob_name, BlobPart, BlobStore, PutError, SALT_BYTES};
use super::{empty_of, is_empty, is_spillable, payload_paths, seq_at, value_entries};
use crate::event::decision::ValueRef;
use crate::event::Id;
use crate::json::{jcs, jcs_bytes, replace_at, value_at};
use crate::ports::PortCall;

/// The most JCS bytes one event may be, as stored.
pub const MAX_EVENT_BYTES: usize = 262_144;

/// A value of more JCS bytes than this leaves its event for a blob.
pub const SPILL_OVER_BYTES: usize = 16_384;

const SIGS_FIX: &str =
    ": its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures";
const STORE_FIX: &str = ": give the node a blob store (ports.blobs) and its payloads leave the log";

/// The carrier with every value its `blobs` names empty in its place.
fn emptied(mut carrier: Value) -> Value {
    for entry in value_entries(&carrier) {
        let empty = value_at(&carrier["data"], &entry.path)
            .filter(|value| is_spillable(value))
            .map(empty_of);
        if let Some(empty) = empty {
            replace_at(&mut carrier["data"], &entry.path, empty);
        }
    }
    carrier
}

/// The values over `over` bytes that no blob names yet, as JCS.
fn overflowing(carrier: &Value, over: usize) -> Vec<(&'static str, String)> {
    let named = value_entries(carrier);
    payload_paths(carrier)
        .into_iter()
        .filter(|path| !named.iter().any(|entry| entry.path == *path))
        .filter_map(|path| {
            let value = value_at(&carrier["data"], path)?;
            let json = (is_spillable(value) && !is_empty(value)).then(|| jcs(value))?;
            (json.len() > over).then_some((path, json))
        })
        .collect()
}

/// The size of a carrier once its values over `over` have left it, before
/// their `blobs` entries: the size `MAX_EVENT_BYTES` bounds.
fn stored_bytes(carrier: &Value, over: Option<usize>) -> usize {
    let mut stored = emptied(carrier.clone());
    for (path, _) in over.map_or_else(Vec::new, |over| overflowing(carrier, over)) {
        let empty = empty_of(value_at(&stored["data"], path).unwrap_or(&Value::Null));
        replace_at(&mut stored["data"], path, empty);
    }
    jcs_bytes(&stored)
}

/// What a writer is told of a carrier whose signatures alone keep it over the
/// limit. `None` for any other.
pub(crate) fn sigs_fix(carrier: &Value, room: usize) -> Option<&'static str> {
    let data = &carrier["data"];
    let signed = data.get("sigs").is_some() || data.pointer("/answer/sigs").is_some();
    (signed && stored_bytes(carrier, Some(0)) + room > MAX_EVENT_BYTES).then_some(SIGS_FIX)
}

/// Why a carrier is over the limit once its values over `over` have left
/// it, with `room` more bytes for what is still to join it.
pub fn too_large(carrier: &Value, over: Option<usize>, room: usize) -> Option<String> {
    // Values leaving an event make it no larger.
    if jcs_bytes(carrier) + room <= MAX_EVENT_BYTES {
        return None;
    }
    let bytes = stored_bytes(carrier, over) + room;
    if bytes <= MAX_EVENT_BYTES {
        return None;
    }
    let fix = sigs_fix(carrier, room).unwrap_or(if over.is_none() { STORE_FIX } else { "" });
    let kind = carrier["kind"].as_str().unwrap_or_default();
    Some(format!(
        "{kind} is {bytes} bytes, over the {MAX_EVENT_BYTES} an event may be{fix}"
    ))
}

/// The carrier as stored: its bytes listed, and every value over `over`
/// bytes put in the run's blobs.
///
/// # Errors
///
/// As the store refuses a put. What was put before it stays in the store,
/// named by nothing.
pub async fn spill(
    blobs: &dyn BlobStore,
    run_id: &Id,
    carrier: &Value,
    over: usize,
) -> Result<Value, PutError> {
    let mut listed = listing_bytes(carrier.clone());
    let mut added = Vec::new();
    for (path, json) in overflowing(&listed, over) {
        let size = Some(json.len() as u64);
        let put = blobs.put(run_id, size, json.as_bytes()).await?;
        added.push(json!({ "path": path, "blob": put.blob, "size": put.size }));
    }
    if !added.is_empty() {
        let mut entries = listed["blobs"].as_array().cloned().unwrap_or_default();
        entries.extend(added);
        listed["blobs"] = entries.into();
    }
    Ok(emptied(listed))
}

/// Why a carrier was not spilled.
#[derive(Debug, thiserror::Error)]
pub enum SpillRefusal {
    /// It is over the size an event may be, and why.
    #[error("{0}")]
    TooLarge(String),
    /// It names bytes the run does not hold, and which.
    #[error("{0}")]
    BlobNotHeld(String),
    /// The run's blobs did not take a value.
    #[error(transparent)]
    Put(#[from] PutError),
}

/// One carrier made ready to append: within the limit, naming only bytes
/// the run holds, and spilled when there is a store to spill to.
///
/// # Errors
///
/// A [`SpillRefusal`]: nothing was put for one that is too large or names
/// bytes the run does not hold.
pub async fn spill_one(
    blobs: Option<&dyn BlobStore>,
    run_id: &Id,
    carrier: &Value,
    over: usize,
    room: usize,
) -> Result<Value, SpillRefusal> {
    if let Some(why) = too_large(carrier, blobs.map(|_| over), room) {
        return Err(SpillRefusal::TooLarge(why));
    }
    let unheld = unheld_bytes(blobs, run_id, std::slice::from_ref(carrier)).await;
    if let Some(why) = unheld.map_err(|error| SpillRefusal::Put(error.into()))? {
        return Err(SpillRefusal::BlobNotHeld(why));
    }
    match blobs {
        None => Ok(carrier.clone()),
        Some(blobs) => Ok(spill(blobs, run_id, carrier, over).await?),
    }
}

/// A spilled value that is not back in its place.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct AbsentValue {
    /// The seq of its event, absent for an input not yet in a log.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// The kind of its event, or of the input.
    pub kind: String,
    /// Where it belongs, as a JSON Pointer into the event's `data`.
    pub path: String,
    /// The name of the blob it left for, which the run may hold no more.
    pub blob: String,
}

/// Every value the carriers name that is empty in its place: of events as
/// stored, all that were spilled, and of events filled, those whose blob was
/// erased or was never there.
pub fn absent_values(carriers: &[Value]) -> Vec<AbsentValue> {
    let mut absent = Vec::new();
    for carrier in carriers {
        for entry in value_entries(carrier) {
            if value_at(&carrier["data"], &entry.path).is_some_and(is_empty) {
                absent.push(AbsentValue {
                    seq: seq_at(carrier),
                    kind: carrier["kind"].as_str().unwrap_or_default().into(),
                    path: entry.path,
                    blob: entry.blob.to_string(),
                });
            }
        }
    }
    absent
}

/// Whether a carrier holds a value its `blobs` names, so it is not as the
/// log stores it and its proofs do not cover it.
pub fn is_filled(carrier: &Value) -> bool {
    value_entries(carrier)
        .iter()
        .any(|entry| value_at(&carrier["data"], &entry.path).is_some_and(|value| !is_empty(value)))
}

/// What a log's `values.erased` events say is gone.
#[derive(Clone, Debug, Default)]
pub struct Erased {
    /// Every value at or before this seq is.
    pub through: u64,
    positions: HashSet<(u64, String)>,
    /// The blobs of bytes erased by name. The descriptors that name them stay
    /// in their events.
    pub blobs: HashSet<String>,
}

impl Erased {
    /// What the `values.erased` among `events` cover, whatever the other
    /// events are. A reader of part of a log misses the records of the rest.
    pub fn by(events: &[Value]) -> Self {
        let mut erased = Self::default();
        let records = events.iter().filter(|e| e["kind"] == "values.erased");
        for (event, seq) in records.filter_map(|e| Some((e, seq_at(e)?))) {
            let Some(values) = event["data"]["values"].as_array() else {
                erased.through = erased.through.max(seq);
                continue;
            };
            for value in values {
                if let Some(blob) = value["blob"].as_str() {
                    erased.blobs.insert(blob.into());
                } else if let (Some(seq), Some(path)) = (seq_at(value), value["path"].as_str()) {
                    erased.positions.insert((seq, path.into()));
                }
            }
        }
        erased
    }

    /// Whether the value at `path` of the event at `seq` is gone. One with no
    /// `seq` is in no log yet, so no record covers it.
    pub fn has(&self, seq: Option<u64>, path: &str) -> bool {
        seq.is_some_and(|seq| {
            seq <= self.through || self.positions.contains(&(seq, path.to_string()))
        })
    }

    /// Whether a record says already that this value, or these bytes, are gone.
    pub(crate) fn covers(&self, value: &ValueRef) -> bool {
        match value {
            ValueRef::Position(at) => self.has(Some(at.seq.get()), &at.path),
            ValueRef::Bytes(bytes) => self.through > 0 || self.blobs.contains(bytes.blob.as_str()),
        }
    }
}

/// A stored blob whose bytes do not hash to its name: the store is broken,
/// and nothing of it is read.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("blob {0} is not the bytes it names")]
pub struct WrongBytes(pub(super) String);

impl WrongBytes {
    /// The name of the blob.
    pub fn blob(&self) -> &str {
        &self.0
    }
}

/// The stored bytes of every blob `fill` reads for these events, by name:
/// not those of a value the log says was erased. One the store does not hold
/// is left out.
///
/// # Errors
///
/// When the store could not answer.
pub async fn stored_values(
    blobs: &dyn BlobStore,
    run_id: &Id,
    events: &[Value],
) -> PortCall<HashMap<String, Vec<u8>>> {
    let erased = Erased::by(events);
    let mut stored = HashMap::new();
    for event in events {
        for entry in value_entries(event) {
            let blob = entry.blob.as_str();
            if erased.has(seq_at(event), &entry.path) || stored.contains_key(blob) {
                continue;
            }
            if let Some(body) = blobs.get(run_id, blob, BlobPart::Stored).await? {
                stored.insert(blob.to_string(), body.bytes);
            }
        }
    }
    Ok(stored)
}

/// The events with every value `stored` holds back in its place, and the
/// values it does not hold or the log says were erased. `stored` is each
/// blob's stored bytes by its name, its salt first.
///
/// # Errors
///
/// [`WrongBytes`] when a blob's bytes do not hash to its name, or are no
/// JSON.
pub fn fill<S: BuildHasher>(
    events: &[Value],
    stored: &HashMap<String, Vec<u8>, S>,
) -> Result<(Vec<Value>, Vec<AbsentValue>), WrongBytes> {
    let erased = Erased::by(events);
    let mut filled = events.to_vec();
    for event in &mut filled {
        let positions = payload_paths(event);
        for entry in value_entries(event) {
            if erased.has(seq_at(event), &entry.path) {
                continue;
            }
            // Only a payload of its kind ever left an event.
            if !positions.contains(&entry.path.as_str()) {
                continue;
            }
            let Some(bytes) = stored.get(entry.blob.as_str()) else {
                continue;
            };
            let wrong = || WrongBytes(entry.blob.to_string());
            if blob_name(bytes) != *entry.blob {
                return Err(wrong());
            }
            let value = serde_json::from_slice(&bytes[SALT_BYTES.min(bytes.len())..]);
            let value = value.map_err(|_| wrong())?;
            replace_at(&mut event["data"], &entry.path, value);
        }
    }
    let absent = absent_values(&filled);
    Ok((filled, absent))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_erased_however_its_seq_is_spelled() {
        let stored = [&[0; SALT_BYTES][..], b"\"a value\""].concat();
        let blob = blob_name(&stored);
        let signal = json!({
            "seq": 1.0, "kind": "input.signal", "data": { "payload": "" },
            "blobs": [{ "path": "/payload", "blob": blob, "size": 9 }],
        });
        let stored = HashMap::from([(blob, stored)]);
        let named = json!({ "values": [{ "seq": 1.0, "path": "/payload" }] });
        for data in [json!({}), named] {
            let record = json!({ "seq": 2.0, "kind": "values.erased", "data": data });
            let (filled, absent) = fill(&[signal.clone(), record], &stored).unwrap();
            assert_eq!(filled[0]["data"]["payload"], "");
            assert_eq!(absent[0].seq, Some(1));
        }
    }
}
