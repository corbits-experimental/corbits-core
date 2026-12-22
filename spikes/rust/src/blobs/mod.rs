//! The values of an event that may leave the log (§3.7): where they sit in
//! each kind's data, the blobs that name them, and the stored form of an
//! event whose values have left it. A carrier is anything with a `kind`, a
//! `data` and maybe `blobs`: an event, or an input on its way to be one.

pub mod bytes;
pub mod held;
pub mod spill;
pub mod store;

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::child::PARENT_TRIGGER;
use crate::event::kind::{classify, Class, KindOf};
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

pub fn empty_of(value: &Value) -> Value {
    match value {
        Value::Array(_) => json!([]),
        Value::Object(_) => json!({}),
        _ => json!(""),
    }
}

pub fn is_empty(value: &Value) -> bool {
    match value {
        Value::String(text) => text.is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

/// A carrier's `blobs`, empty when it has none.
pub fn entries(carrier: &Value) -> Vec<BlobEntry> {
    let entries = carrier["blobs"].as_array().into_iter().flatten();
    entries
        .filter_map(|entry| serde_json::from_value(entry.clone()).ok())
        .collect()
}

/// The entries that name spilled values, not bytes a payload names itself.
pub fn value_entries(carrier: &Value) -> Vec<BlobEntry> {
    let mut entries = entries(carrier);
    entries.retain(|entry| entry.media_type.is_none());
    entries
}

/// Why a carrier is not in stored form: `blobs` names a position its kind
/// has not, one twice, or a value still in its place. `None` when it is.
pub fn stored_form(carrier: &Value) -> Option<String> {
    let kind = carrier["kind"].as_str().unwrap_or_default();
    let positions = payload_paths(carrier);
    let mut seen = HashSet::new();
    for entry in entries(carrier) {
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
