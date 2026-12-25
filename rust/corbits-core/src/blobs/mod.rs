//! The values of an event that may leave the log (§3.7): where they sit in
//! each kind's data, the blobs that name them, and the stored form of an
//! event whose values have left it. A carrier is anything with a `kind`, a
//! `data` and maybe `blobs`: an event, or an input on its way to be one.

pub mod bytes;
pub mod held;
pub mod spill;
pub mod spilling;
pub mod store;
pub(crate) mod writing;

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::child::PARENT_TRIGGER;
use crate::event::kind::{classify, Class, KindOf};
use crate::event::number::read_integers;
use crate::event::shapes::BlobEntry;
use crate::json::value_at;

const TOOL_RESULT: [&str; 3] = [
    "/result/output/result/content",
    "/result/output/result/detail",
    "/result/output/result/pending/request",
];
const MESSAGE: [&str; 3] = [
    "/message/content",
    "/message/payload",
    "/message/attachments",
];

/// The kernel kinds that hold values, and where each does.
fn kernel_paths(kind: &str) -> &'static [&'static str] {
    match kind {
        "run.started" => &["/trigger/payload"],
        "run.completed" | "step.completed" => &["/output/ref"],
        "run.failed" | "step.failed" => &["/error/message"],
        "step.started" | "child.spawned" => &["/input/ref"],
        "child.cancelRequested" => &["/input/data"],
        "gate.opened" => &["/request", "/call/arguments"],
        "turn.appended" => &["/turn/content"],
        "turn.compacted" => &["/summary"],
        "intent.inference.complete" => &["/input/turns"],
        "intent.tools.run" | "intent.isolation.call" => &["/input/call/arguments"],
        "intent.access.decide" => &["/input/context"],
        "intent.messaging.send" => &[
            "/input/message/content",
            "/input/message/payload",
            "/input/message/attachments",
        ],
        "outcome.inference.complete" => &["/result/output/turn/content"],
        "outcome.tools.run" | "outcome.isolation.call" => &TOOL_RESULT,
        "outcome.access.decide" => &["/result/output/request"],
        "input.message" | "message.sent" => &MESSAGE,
        "input.signal" => &["/payload"],
        "input.childEnded" => &["/end/output/ref", "/end/error/message"],
        "input.answer" => &["/answer/content"],
        "input.refused" => &["/message"],
        _ => &[],
    }
}

/// The positions of a carrier's values, as JSON Pointers into its data: a
/// module's one open slot, and the message of any outcome's failure.
pub fn payload_paths(carrier: &Value) -> Vec<&'static str> {
    let kind = carrier["kind"].as_str().unwrap_or_default();
    // A parent's trigger is the node's, all but the input it passes on.
    if kind == "run.started" && carrier["data"]["trigger"]["type"] == PARENT_TRIGGER {
        return vec!["/trigger/payload/input/ref"];
    }
    let mut paths = kernel_paths(kind).to_vec();
    let class = match classify(kind) {
        KindOf::Kernel(class) => Some(class),
        KindOf::Module { class, .. } => {
            paths.push(match class {
                Class::Decision | Class::Input => "/data",
                Class::Intent => "/input",
                Class::Outcome => "/result/output",
            });
            Some(class)
        }
        KindOf::Unknown => None,
    };
    if class == Some(Class::Outcome) {
        paths.push("/result/error/message");
    }
    paths
}

/// Whether a value can leave its event: a number, a boolean and a null
/// have no empty form to leave behind.
pub fn is_spillable(value: &Value) -> bool {
    matches!(value, Value::String(_) | Value::Array(_) | Value::Object(_))
}

/// What a value that left its event leaves in its place: the empty string,
/// list or object, by its own type. For a value that is none of these, which
/// never leaves, it is the empty string.
pub fn empty_of(value: &Value) -> Value {
    match value {
        Value::Array(_) => json!([]),
        Value::Object(_) => json!({}),
        _ => json!(""),
    }
}

/// Whether a value is the empty string, list or object: what a position holds
/// once its value has left. A null is a value and not empty.
pub fn is_empty(value: &Value) -> bool {
    match value {
        Value::String(text) => text.is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

/// A `seq` as JSON spells it, `1.0` as `1`. `None` for what is no count.
pub(crate) fn seq_at(value: &Value) -> Option<u64> {
    let mut seq = value["seq"].clone();
    read_integers(&mut seq);
    seq.as_u64()
}

/// Each entry of a carrier's `blobs`, or why it is none.
fn read_entries(
    carrier: &Value,
) -> impl Iterator<Item = Result<BlobEntry, serde_json::Error>> + '_ {
    let entries = carrier["blobs"].as_array().into_iter().flatten();
    entries.map(|entry| {
        let mut entry = entry.clone();
        read_integers(&mut entry);
        serde_json::from_value(entry)
    })
}

/// A carrier's `blobs`, empty when it has none. An entry that is none is
/// left out: no event has one, but an input still queued may.
pub(crate) fn entries(carrier: &Value) -> Vec<BlobEntry> {
    read_entries(carrier).filter_map(Result::ok).collect()
}

/// The entries that name spilled values, not bytes a payload names itself.
pub(crate) fn value_entries(carrier: &Value) -> Vec<BlobEntry> {
    let mut entries = entries(carrier);
    entries.retain(|entry| entry.media_type.is_none());
    entries
}

/// Why a carrier is not in stored form: `blobs` holds what is no entry, or
/// names a position its kind has not, one twice, or a value still in its
/// place. `None` when it is.
pub fn stored_form(carrier: &Value) -> Option<String> {
    let kind = carrier["kind"].as_str().unwrap_or_default();
    let positions = payload_paths(carrier);
    let mut seen = HashSet::new();
    for entry in read_entries(carrier) {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => return Some(format!("blobs holds an entry that is none: {error}")),
        };
        let path = &entry.path;
        if !positions.contains(&path.as_str()) {
            return Some(format!(
                "blobs names {path}, which is not a payload of {kind}"
            ));
        }
        let key = match entry.media_type {
            Some(_) => format!("{path} {}", entry.blob),
            None => path.clone(),
        };
        if !seen.insert(key) {
            return Some(format!("blobs names {path} twice"));
        }
        let left = value_at(&carrier["data"], path);
        if entry.media_type.is_none() && !left.is_some_and(is_empty) {
            return Some(format!(
                "data{} must be empty, its value in the blob blobs names: append an event as stored",
                path.replace('/', ".")
            ));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blob_entry_hides_from_no_check_of_the_stored_form() {
        let blob = format!("sha256-{}", "0".repeat(64));
        let carrier = |entry: Value| json!({ "kind": "input.signal", "data": { "payload": "in place" }, "blobs": [entry] });
        let spelled = json!({ "path": "/payload", "blob": blob, "size": 8.0 });
        let why = stored_form(&carrier(spelled)).unwrap();
        assert!(why.contains("must be empty"), "{why}");
        let none = json!({ "path": "/payload", "blob": blob, "size": -1 });
        let why = stored_form(&carrier(none)).unwrap();
        assert!(why.contains("an entry that is none"), "{why}");
    }
}
