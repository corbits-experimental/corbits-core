//! Values leaving their events for blobs, and coming back (§3.7).

use std::collections::HashSet;

use serde_json::{json, Value};

use super::bytes::{listing_bytes, unheld_bytes};
use super::store::{blob_name, BlobStore, PutError, RunClosed, SALT_BYTES};
use super::{empty_of, is_empty, is_spillable, payload_paths, value_entries};
use crate::json::{jcs, jcs_bytes, value_at, with_value};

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
            carrier["data"] = with_value(carrier["data"].take(), &entry.path, empty);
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
        stored["data"] = with_value(stored["data"].take(), path, empty);
    }
    jcs_bytes(&stored)
}

/// Whether the carrier's signatures alone keep it over the limit.
fn signed_over(carrier: &Value, room: usize) -> bool {
    let data = &carrier["data"];
    let signed = data.get("sigs").is_some() || data.pointer("/answer/sigs").is_some();
    signed && stored_bytes(carrier, Some(0)) + room > MAX_EVENT_BYTES
}

/// Why a carrier is over the limit once its values over `over` have left
/// it, with `room` more bytes for what is still to join it.
pub fn too_large(carrier: &Value, over: Option<usize>, room: usize) -> Option<String> {
    let bytes = stored_bytes(carrier, over) + room;
    if bytes <= MAX_EVENT_BYTES {
        return None;
    }
    let fix = if signed_over(carrier, room) {
        SIGS_FIX
    } else if over.is_none() {
        STORE_FIX
    } else {
        ""
    };
    let kind = carrier["kind"].as_str().unwrap_or_default();
    Some(format!(
        "{kind} is {bytes} bytes, over the {MAX_EVENT_BYTES} an event may be{fix}"
    ))
}

/// The carrier as stored: its bytes listed, and every value over `over`
/// bytes put in the run's blobs.
pub fn spill(
    blobs: &dyn BlobStore,
    run_id: &str,
    carrier: &Value,
    over: usize,
) -> Result<Value, RunClosed> {
    let mut listed = listing_bytes(carrier.clone());
    let mut added = Vec::new();
    for (path, json) in overflowing(&listed, over) {
        let put = blobs.put(run_id, Some(json.len() as u64), json.as_bytes());
        let put = match put {
            Ok(put) => put,
            Err(PutError::Closed(closed)) => return Err(closed),
            Err(PutError::Size(_)) => unreachable!("an event's value is within a blob's size"),
        };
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
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SpillRefusal {
    TooLarge(String),
    BlobNotHeld(String),
    Closed(RunClosed),
}

/// One carrier made ready to append: within the limit, naming only bytes
/// the run holds, and spilled when there is a store to spill to.
pub fn spill_one(
    blobs: Option<&dyn BlobStore>,
    run_id: &str,
    carrier: &Value,
    over: usize,
    room: usize,
) -> Result<Value, SpillRefusal> {
    if let Some(why) = too_large(carrier, blobs.map(|_| over), room) {
        return Err(SpillRefusal::TooLarge(why));
    }
    if let Some(why) = unheld_bytes(blobs, run_id, std::slice::from_ref(carrier)) {
        return Err(SpillRefusal::BlobNotHeld(why));
    }
    match blobs {
        None => Ok(carrier.clone()),
        Some(blobs) => spill(blobs, run_id, carrier, over).map_err(SpillRefusal::Closed),
    }
}

/// A spilled value that is not back in its place.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct AbsentValue {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    pub kind: String,
    pub path: String,
    pub blob: String,
}

pub fn absent_values(carriers: &[Value]) -> Vec<AbsentValue> {
    let mut absent = Vec::new();
    for carrier in carriers {
        for entry in value_entries(carrier) {
            if value_at(&carrier["data"], &entry.path).is_some_and(is_empty) {
                absent.push(AbsentValue {
                    seq: carrier["seq"].as_u64(),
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
    pub blobs: HashSet<String>,
}

impl Erased {
    pub fn by(events: &[Value]) -> Self {
        let mut erased = Self::default();
        let records = events.iter().filter(|e| e["kind"] == "values.erased");
        for (event, seq) in records.filter_map(|e| Some((e, e["seq"].as_u64()?))) {
            let Some(values) = event["data"]["values"].as_array() else {
                erased.through = erased.through.max(seq);
                continue;
            };
            for value in values {
                if let Some(blob) = value["blob"].as_str() {
                    erased.blobs.insert(blob.into());
                } else if let (Some(seq), Some(path)) =
                    (value["seq"].as_u64(), value["path"].as_str())
                {
                    erased.positions.insert((seq, path.into()));
                }
            }
        }
        erased
    }

    pub fn has(&self, seq: Option<u64>, path: &str) -> bool {
        seq.is_some_and(|seq| {
            seq <= self.through || self.positions.contains(&(seq, path.to_string()))
        })
    }
}

/// A stored blob whose bytes do not hash to its name: the store is broken,
/// and nothing of it is read.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("blob {0} is not the bytes it names")]
pub struct WrongBytes(String);

/// The events with every value `stored` holds back in its place, and the
/// values it does not hold or the log says were erased. `stored` answers a
/// blob's stored bytes, its salt first.
pub fn fill(
    events: &[Value],
    stored: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<(Vec<Value>, Vec<AbsentValue>), WrongBytes> {
    let erased = Erased::by(events);
    let mut filled = events.to_vec();
    for event in &mut filled {
        for entry in value_entries(event) {
            if erased.has(event["seq"].as_u64(), &entry.path) {
                continue;
            }
            let Some(bytes) = stored(&entry.blob) else {
                continue;
            };
            let wrong = || WrongBytes(entry.blob.to_string());
            if blob_name(&bytes) != *entry.blob {
                return Err(wrong());
            }
            let value = serde_json::from_slice(&bytes[SALT_BYTES.min(bytes.len())..]);
            let value = value.map_err(|_| wrong())?;
            event["data"] = with_value(event["data"].take(), &entry.path, value);
        }
    }
    let absent = absent_values(&filled);
    Ok((filled, absent))
}
