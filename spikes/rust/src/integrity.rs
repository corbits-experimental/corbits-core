//! The chained log (§2.4): a scheme links each event to the one before it,
//! a store in front of another seals what it appends, and a reader checks a
//! whole log.

use serde_json::{json, Value};

use crate::blobs::spill::is_filled;
use crate::event::FORMAT;

/// What a scheme found of a chain: who signed each event, or the first that
/// is wrong.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    Whole { signers: Vec<Option<String>> },
    Broken { index: usize, reason: String },
}

pub trait Scheme: Send + Sync {
    /// The tag every `prev` it writes begins with, before a `-`.
    fn id(&self) -> &str;
    /// `events` with the `prev` and `proof` that chain them after `head`.
    /// Fails only when a key it signs with is none.
    fn seal(&self, head: Option<&Value>, events: Vec<Value>) -> Result<Vec<Value>, String>;
    fn verify(&self, head: Option<&Value>, events: &[Value]) -> Report;
}

/// What of an event a link covers: all but its proof, and its `seq`, which
/// the store assigns after.
pub fn chain_content(event: &Value) -> Value {
    let mut covered = event.clone();
    if let Value::Object(fields) = &mut covered {
        fields.remove("proof");
        fields.remove("seq");
    }
    covered
}

/// The tag of the scheme that wrote `prev`.
pub fn scheme_tag(prev: &str) -> &str {
    prev.split_once('-').map_or("", |(tag, _)| tag)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LogVerdict {
    Whole {
        scheme: String,
        signers: Vec<Option<String>>,
    },
    /// The first seq that is wrong, 0 for a log of no events.
    Broken { seq: u64, reason: String },
}

fn bad(seq: usize, why: impl std::fmt::Display) -> LogVerdict {
    LogVerdict::Broken {
        seq: seq as u64,
        reason: format!("seq {seq}: {why}"),
    }
}

/// Whether a log read from seq 1 is whole and, given `trusted`, every event
/// of it signed by one of those keys.
pub fn verify_log(
    events: &[Value],
    schemes: &[&dyn Scheme],
    trusted: Option<&[String]>,
) -> LogVerdict {
    let seq = |i: usize| (i + 1) as u64;
    let mut placed = events.iter().enumerate();
    if let Some((i, _)) = placed.find(|(i, event)| event["seq"].as_u64() != Some(seq(*i))) {
        return bad(i + 1, "it is out of place");
    }
    for (i, event) in events.iter().enumerate() {
        if event["v"] != json!(FORMAT) {
            let why = format!(
                "format {}, and this reader reads up to {FORMAT}",
                event["v"]
            );
            return bad(i + 1, why);
        }
        if is_filled(event) {
            return bad(
                i + 1,
                "it holds a value its blobs name: verify a log as stored, then fill it",
            );
        }
    }
    let Some(first) = events.first() else {
        return bad(0, "the log is empty");
    };
    let Some(prev) = first["prev"].as_str() else {
        return bad(1, "it carries no prev: the log is not chained");
    };
    let tag = scheme_tag(prev);
    let Some(scheme) = schemes.iter().find(|scheme| scheme.id() == tag) else {
        return bad(
            1,
            format!("the log is chained with \"{tag}\", not a scheme this reader knows"),
        );
    };
    let signers = match scheme.verify(None, events) {
        Report::Broken { index, reason } => return bad(index + 1, reason),
        Report::Whole { signers } => signers,
    };
    if let Some(trusted) = trusted {
        let untrusted =
            |key: &Option<String>| !key.as_ref().is_some_and(|key| trusted.contains(key));
        if let Some(index) = signers.iter().position(untrusted) {
            return bad(
                index + 1,
                match signers[index] {
                    None => "it is unsigned",
                    Some(_) => "it is signed by a key not trusted",
                },
            );
        }
    }
    LogVerdict::Whole {
        scheme: scheme.id().to_string(),
        signers,
    }
}

/// The one call of a store a sealing door makes at a time, both as the
/// store's own JSON.
pub trait SealedStore {
    fn append(&mut self, request: Value) -> Result<Value, String>;
    /// The event at `seq` of the run, if there is one.
    fn event_at(&mut self, run_id: &str, seq: u64) -> Result<Option<Value>, String>;
}

/// Appends through the scheme: the events are chained to the one before
/// them, and one that claims a link of its own is refused. The store judges
/// what is malformed and what only fences.
pub fn append_sealed(
    store: &mut impl SealedStore,
    scheme: &dyn Scheme,
    mut request: Value,
) -> Result<Value, String> {
    let events = request["events"].as_array().cloned().unwrap_or_default();
    if events.is_empty() || crate::ports::parse_append(&request).is_err() {
        return store.append(request);
    }
    let claims = |event: &Value| event.get("prev").is_some() || event.get("proof").is_some();
    if events.iter().any(claims) {
        return Ok(json!({ "ok": false, "error": "ChainBroken" }));
    }
    let run_id = request["runId"].as_str().unwrap_or_default().to_string();
    let expected = request["expectedSeq"].as_u64().unwrap_or(0);
    let head = if expected == 0 {
        None
    } else {
        let head = store.event_at(&run_id, expected)?;
        if head.is_none() {
            // The log is shorter than the caller thinks: it is told so, but
            // only once its lease is known to hold.
            let fence = json!({ "runId": run_id, "lease": request["lease"], "events": [] });
            let fenced = store.append(fence)?;
            return Ok(if fenced["ok"] == true {
                json!({ "ok": false, "error": "SequenceConflict" })
            } else {
                fenced
            });
        }
        head
    };
    request["events"] = scheme.seal(head.as_ref(), events)?.into();
    store.append(request)
}
