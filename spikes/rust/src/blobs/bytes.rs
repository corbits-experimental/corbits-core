//! Bytes a payload names by descriptor, `{ blob, mediaType, size }`: listed
//! in the event's `blobs` as it is appended, checked against what the run
//! holds, and copied when a payload passes from one run to another.

use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;

use serde_json::{json, Value};

use super::store::{BlobStore, PutError, RunClosed};
use super::{entries, payload_paths};
use crate::child::child_link;
use crate::event::shapes::{BlobEntry, Trigger};
use crate::event::text::BlobName;
use crate::json::value_at;

/// The descriptors anywhere in `value`, in order.
fn descriptors(value: &Value, found: &mut Vec<Value>) {
    match value {
        Value::Array(items) => items.iter().for_each(|item| descriptors(item, found)),
        Value::Object(map) => {
            let blob = map.get("blob").and_then(Value::as_str);
            let named = blob.is_some_and(|blob| BlobName::new(blob).is_ok());
            let typed = map.get("mediaType").is_some_and(Value::is_string)
                && map.get("size").is_some_and(Value::is_number);
            if named && typed {
                found.push(value.clone());
            }
            map.values().for_each(|item| descriptors(item, found));
        }
        _ => {}
    }
}

/// The entry of every descriptor in a carrier's payloads, a structured ref
/// read as the JSON it is.
fn named_bytes(carrier: &Value) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut listed = Vec::new();
    for path in payload_paths(carrier) {
        let Some(value) = value_at(&carrier["data"], path) else {
            continue;
        };
        let mut found = Vec::new();
        match value.as_str().and_then(|text| text.strip_prefix("json:")) {
            Some(json) => {
                if let Ok(value) = serde_json::from_str(json) {
                    descriptors(&value, &mut found);
                }
            }
            None => descriptors(value, &mut found),
        }
        for bytes in found {
            if seen.insert((path, bytes["blob"].to_string())) {
                listed.push(json!({
                    "path": path,
                    "blob": bytes["blob"],
                    "size": bytes["size"],
                    "mediaType": bytes["mediaType"],
                }));
            }
        }
    }
    listed
}

/// The carrier with every descriptor its payloads hold listed in `blobs`.
pub fn listing_bytes(mut carrier: Value) -> Value {
    let mut listed = carrier["blobs"].as_array().cloned().unwrap_or_default();
    let has = |entry: &Value| {
        let same = |held: &Value| held["path"] == entry["path"] && held["blob"] == entry["blob"];
        listed.iter().any(same)
    };
    let mut added = named_bytes(&carrier);
    added.retain(|entry| !has(entry));
    if !added.is_empty() {
        listed.extend(added);
        carrier["blobs"] = listed.into();
    }
    carrier
}

/// Why the run does not hold, at the size named, some bytes `carriers`
/// name.
pub fn unheld_bytes(
    blobs: Option<&dyn BlobStore>,
    run_id: &str,
    carriers: &[Value],
) -> Option<String> {
    for (index, carrier) in carriers.iter().enumerate() {
        let mut named: Vec<BlobEntry> = (named_bytes(carrier).into_iter())
            .filter_map(|entry| serde_json::from_value(entry).ok())
            .collect();
        named.extend(
            entries(carrier)
                .into_iter()
                .filter(|e| e.media_type.is_some()),
        );
        for entry in named {
            let held = blobs.and_then(|blobs| blobs.stat(run_id, &entry.blob));
            let what = match held {
                Some(size) if size == entry.size => continue,
                Some(size) => format!("which the run holds at {size} bytes"),
                None => "which the run does not hold".into(),
            };
            return Some(format!(
                "events[{index}] names blob {} of {} bytes at {}, {what}: put the bytes into the run first",
                entry.blob, entry.size, entry.path
            ));
        }
    }
    None
}

/// Copies blobs from one run to another, whose own salt gives each a name
/// of its own: the names, old to new, of those `from` holds.
pub fn copy_blobs(
    blobs: &dyn BlobStore,
    from: &str,
    to: &str,
    ids: impl IntoIterator<Item = String>,
) -> Result<HashMap<String, String>, RunClosed> {
    let mut names = HashMap::new();
    for blob in ids {
        if names.contains_key(&blob) {
            continue;
        }
        if let Some(content) = blobs.get(from, &blob, None, false) {
            match blobs.put(to, Some(content.size), &content.bytes) {
                Ok(copy) => names.insert(blob, copy.blob),
                Err(PutError::Closed(closed)) => return Err(closed),
                Err(PutError::Size(_)) => None,
            };
        }
    }
    Ok(names)
}

/// `value` with every blob named by its name in the other run, in a
/// structured ref's text as in a payload.
pub fn renamed<S: BuildHasher>(mut value: Value, names: &HashMap<String, String, S>) -> Value {
    fn rename<S: BuildHasher>(value: &mut Value, names: &HashMap<String, String, S>) {
        match value {
            Value::String(text) => {
                for (from, to) in names {
                    if text.contains(from) {
                        *text = text.replace(from, to);
                    }
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| rename(item, names)),
            Value::Object(map) => map.values_mut().for_each(|item| rename(item, names)),
            _ => {}
        }
    }
    rename(&mut value, names);
    value
}

/// The run a carrier's payload comes from, when a node passes it on: a
/// parent's for a child's start, the sender's for a message, the child's
/// for its end.
fn sender(carrier: &Value) -> Option<String> {
    let data = &carrier["data"];
    let from = match carrier["kind"].as_str()? {
        "input.childEnded" => &data["childRunId"],
        "input.message" => &data["message"]["fromRunId"],
        "run.started" => {
            let trigger: Trigger = serde_json::from_value(data["trigger"].clone()).ok()?;
            return child_link(&trigger).map(|link| link.parent_run_id.to_string());
        }
        _ => return None,
    };
    from.as_str().map(str::to_string)
}

/// The carrier as `to` takes it: the bytes it names copied into the run.
pub fn hand_off(
    blobs: Option<&dyn BlobStore>,
    to: &str,
    carrier: Value,
) -> Result<Value, RunClosed> {
    let (Some(blobs), Some(from)) = (blobs, sender(&carrier)) else {
        return Ok(carrier);
    };
    let ids = named_bytes(&carrier).into_iter();
    let ids = ids.filter_map(|entry| entry["blob"].as_str().map(str::to_string));
    let names = copy_blobs(blobs, &from, to, ids)?;
    Ok(renamed(carrier, &names))
}
