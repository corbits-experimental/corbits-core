//! Bytes a payload names by descriptor, `{ blob, mediaType, size }`: listed
//! in the event's `blobs` as it is appended, checked against what the run
//! holds, and copied when a payload passes from one run to another.

use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;

use serde_json::{json, Value};

use super::payload_paths;
use super::spill::WrongBytes;
use super::store::{blob_name, BlobPart, BlobStore, PutError, SALT_BYTES};
use crate::child::child_link;
use crate::event::number::read_integers;
use crate::event::shapes::Trigger;
use crate::event::text::BlobName;
use crate::event::Id;
use crate::json::value_at;
use crate::ports::{PortCall, PortError};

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
                let mut entry = json!({
                    "path": path,
                    "blob": bytes["blob"],
                    "size": bytes["size"],
                    "mediaType": bytes["mediaType"],
                });
                read_integers(&mut entry);
                listed.push(entry);
            }
        }
    }
    listed
}

/// The carrier with every descriptor its payloads hold listed in `blobs`.
pub fn listing_bytes(mut carrier: Value) -> Value {
    let mut added = named_bytes(&carrier);
    if added.is_empty() {
        return carrier;
    }
    let place = |entry: &Value| {
        let text = |key: &str| entry[key].as_str().map(str::to_string);
        (text("path"), text("blob"))
    };
    let mut listed = carrier["blobs"].as_array().cloned().unwrap_or_default();
    let has: HashSet<_> = listed.iter().map(place).collect();
    added.retain(|entry| !has.contains(&place(entry)));
    if !added.is_empty() {
        listed.extend(added);
        carrier["blobs"] = listed.into();
    }
    carrier
}

/// The bytes a carrier names: every descriptor in its payloads, and every
/// entry of `blobs` with a media type. An entry is kept however malformed,
/// for whoever checks it to refuse.
fn all_named(carrier: &Value) -> Vec<Value> {
    let mut named = named_bytes(carrier);
    let listed = carrier["blobs"].as_array().into_iter().flatten();
    for entry in listed.filter(|entry| entry.get("mediaType").is_some()) {
        let mut entry = entry.clone();
        read_integers(&mut entry);
        named.push(entry);
    }
    named
}

/// Why the run does not hold, at the size named, some bytes `carriers`
/// name. A size that is no count of bytes is one no run holds.
///
/// # Errors
///
/// When the store could not answer.
pub async fn unheld_bytes(
    blobs: Option<&dyn BlobStore>,
    run_id: &Id,
    carriers: &[Value],
) -> PortCall<Option<String>> {
    for (index, carrier) in carriers.iter().enumerate() {
        let named = all_named(carrier);
        if named.is_empty() {
            continue;
        }
        let name = |entry: &Value| BlobName::new(entry["blob"].as_str()?).ok();
        // A store is asked only for what can be a blob's name.
        let ids: Vec<String> = (named.iter().filter_map(name))
            .map(|blob| blob.to_string())
            .collect();
        let sizes = match blobs {
            Some(blobs) => blobs.stat(run_id, &ids).await?,
            None => Vec::new(),
        };
        let mut sizes = sizes.into_iter();
        for entry in named {
            let held = name(&entry).and_then(|_| sizes.next().flatten());
            let what = match held {
                Some(size) if entry["size"].as_u64() == Some(size) => continue,
                Some(size) => format!("which the run holds at {size} bytes"),
                None => "which the run does not hold".into(),
            };
            let text = |key: &str| entry[key].as_str().unwrap_or_default();
            return Ok(Some(format!(
                "events[{index}] names blob {} of {} bytes at {}, {what}: put the bytes into the run first",
                text("blob"), entry["size"], text("path")
            )));
        }
    }
    Ok(None)
}

/// Copies blobs from one run to another, whose own salt gives each a name
/// of its own: the names, old to new, of those `from` holds.
///
/// A blob is checked against its name on the way, since its copy's name
/// would vouch for whatever was copied.
///
/// # Errors
///
/// [`PutError::Port`] when a blob is not what it names or the store could
/// not answer, and as it refuses a put. The copies made before it stay in
/// `to`, named by nothing.
pub async fn copy_blobs(
    blobs: &dyn BlobStore,
    from: &Id,
    to: &Id,
    ids: Vec<String>,
) -> Result<HashMap<String, String>, PutError> {
    let mut names = HashMap::new();
    let mut asked = HashSet::new();
    for blob in ids {
        if !asked.insert(blob.clone()) {
            continue;
        }
        let Some(held) = blobs.get(from, &blob, BlobPart::Stored).await? else {
            continue;
        };
        let content = held.bytes.get(SALT_BYTES..);
        let Some(content) = content.filter(|_| blob_name(&held.bytes) == blob) else {
            let wrong = WrongBytes(blob);
            return Err(PortError::new(wrong.to_string()).with_source(wrong).into());
        };
        let size = Some(content.len() as u64);
        let copy = blobs.put(to, size, content).await?;
        names.insert(blob, copy.blob);
    }
    Ok(names)
}

/// How a blob's name begins, and how long the whole of it is.
const NAME_PREFIX: &str = "sha256-";
const NAME_BYTES: usize = NAME_PREFIX.len() + 64;

/// `text` with every blob name `names` holds replaced, read once however
/// many there are.
fn renamed_text<S: BuildHasher>(text: String, names: &HashMap<String, String, S>) -> String {
    let mut rest = text.as_str();
    let mut out = String::new();
    while let Some(at) = rest.find(NAME_PREFIX) {
        let name = rest.get(at..at + NAME_BYTES);
        let (to, after) = match name.and_then(|name| names.get(name)) {
            Some(to) => (to.as_str(), at + NAME_BYTES),
            None => (NAME_PREFIX, at + NAME_PREFIX.len()),
        };
        out.push_str(&rest[..at]);
        out.push_str(to);
        rest = &rest[after..];
    }
    if out.is_empty() {
        return text;
    }
    out.push_str(rest);
    out
}

/// `value` with every blob named by its name in the other run, wherever its
/// JSON spells one: in a structured ref's text and an object's keys too.
pub fn renamed<S: BuildHasher>(value: Value, names: &HashMap<String, String, S>) -> Value {
    if names.is_empty() {
        return value;
    }
    match value {
        Value::String(text) => renamed_text(text, names).into(),
        Value::Array(items) => (items.into_iter())
            .map(|item| renamed(item, names))
            .collect(),
        Value::Object(map) => (map.into_iter())
            .map(|(key, item)| (renamed_text(key, names), renamed(item, names)))
            .collect(),
        other => other,
    }
}

/// The run a carrier's payload comes from, when a node passes it on: a
/// parent's for a child's start, the sender's for a message, the child's
/// for its end.
fn sender(carrier: &Value) -> Option<Id> {
    let data = &carrier["data"];
    let from = match carrier["kind"].as_str()? {
        "input.childEnded" => &data["childRunId"],
        "input.message" => &data["message"]["fromRunId"],
        "run.started" => {
            let trigger: Trigger = serde_json::from_value(data["trigger"].clone()).ok()?;
            return Some(child_link(&trigger)?.parent_run_id);
        }
        _ => return None,
    };
    Id::new(from.as_str()?).ok()
}

/// The carrier as `to` takes it: the bytes it names copied into the run.
/// One that comes from no other run is answered as it is.
///
/// # Errors
///
/// As [`copy_blobs`].
pub async fn hand_off(
    blobs: Option<&dyn BlobStore>,
    to: &Id,
    carrier: Value,
) -> Result<Value, PutError> {
    let (Some(blobs), Some(from)) = (blobs, sender(&carrier)) else {
        return Ok(carrier);
    };
    let ids = named_bytes(&carrier).into_iter();
    let ids = ids.filter_map(|entry| entry["blob"].as_str().map(str::to_string));
    let names = copy_blobs(blobs, &from, to, ids.collect()).await?;
    Ok(renamed(carrier, &names))
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;

    use super::*;
    use crate::blobs::store::{BlobBody, Deleting, MemoryBlobs, PutResult};

    fn run(id: &str) -> Id {
        Id::new(id).unwrap()
    }

    fn naming(blob: &str, size: &Value) -> Value {
        let payload = json!({ "blob": blob, "mediaType": "text/plain", "size": size });
        json!({ "kind": "input.signal", "data": { "payload": payload } })
    }

    #[tokio::test]
    async fn bytes_named_at_a_size_that_is_none_are_not_held() {
        let blobs = MemoryBlobs::default();
        let put = blobs.put(&run("r"), None, b"abc").await.unwrap();
        let unheld = async |carrier: Value| {
            let unheld = unheld_bytes(Some(&blobs), &run("r"), &[carrier]).await;
            unheld.unwrap()
        };
        assert_eq!(unheld(naming(&put.blob, &json!(3))).await, None);
        assert_eq!(unheld(naming(&put.blob, &json!(3.0))).await, None);
        for size in [json!(4), json!(1.5), json!(-1)] {
            assert!(unheld(naming(&put.blob, &size)).await.is_some());
        }
        let absent = format!("sha256-{}", "0".repeat(64));
        assert!(unheld(naming(&absent, &json!(1.5))).await.is_some());
    }

    #[tokio::test]
    async fn an_entry_that_names_no_blob_hides_none_after_it() {
        let blobs = MemoryBlobs::default();
        let put = blobs.put(&run("r"), None, b"abc").await.unwrap();
        let mut carrier = naming(&put.blob, &json!(3));
        carrier["blobs"] =
            json!([{ "path": "/payload", "blob": "../x", "size": 3, "mediaType": "a/b" }]);
        let why = unheld_bytes(Some(&blobs), &run("r"), &[carrier]).await;
        assert!(why.unwrap().unwrap().contains("../x"));
    }

    #[tokio::test]
    async fn a_size_spelled_with_a_fraction_is_listed_as_the_integer_it_is() {
        let blob = format!("sha256-{}", "0".repeat(64));
        let listed = listing_bytes(naming(&blob, &json!(3.0)));
        assert_eq!(listed["blobs"][0]["size"].as_u64(), Some(3));
    }

    /// Holds one blob, whatever its bytes are, under any name asked for.
    struct Corrupt;

    #[async_trait]
    impl BlobStore for Corrupt {
        async fn put(&self, _: &Id, _: Option<u64>, _: &[u8]) -> Result<PutResult, PutError> {
            panic!("nothing is copied")
        }
        async fn get(&self, _: &Id, _: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
            Ok(Some(BlobBody::of(&[0; 20], part)))
        }
        async fn stat(&self, _: &Id, _: &[String]) -> PortCall<Vec<Option<u64>>> {
            Ok(vec![Some(4)])
        }
        async fn delete(&self, _: &Id, _: &Deleting) -> PortCall<()> {
            Ok(())
        }
        async fn close(&self, _: &Id) -> PortCall<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_blob_that_is_not_what_it_names_is_not_copied() {
        let ids = vec![format!("sha256-{}", "0".repeat(64))];
        let copied = copy_blobs(&Corrupt, &run("a"), &run("b"), ids).await;
        assert!(matches!(copied, Err(PutError::Port(_))));
    }

    #[test]
    fn a_name_is_replaced_wherever_the_json_spells_it() {
        let (from, other) = ("a".repeat(64), "b".repeat(64));
        let (from, other) = (format!("sha256-{from}"), format!("sha256-{other}"));
        let names = HashMap::from([(from.clone(), "NEW".to_string())]);
        let value = json!({
            &from: [&from, format!("é sha256-{from}, {other}{from}")],
            "text": "sha256-é",
        });
        let expected = json!({
            "NEW": ["NEW", format!("é sha256-NEW, {other}NEW")],
            "text": "sha256-é",
        });
        assert_eq!(renamed(value, &names), expected);
    }

    /// Holds nothing, and counts how often it is asked.
    #[derive(Default)]
    struct Empty(std::sync::atomic::AtomicUsize);

    #[async_trait]
    impl BlobStore for Empty {
        async fn put(&self, _: &Id, _: Option<u64>, _: &[u8]) -> Result<PutResult, PutError> {
            panic!("nothing is copied")
        }
        async fn get(&self, _: &Id, _: &str, _: BlobPart) -> PortCall<Option<BlobBody>> {
            self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(None)
        }
        async fn stat(&self, _: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
            Ok(vec![None; blobs.len()])
        }
        async fn delete(&self, _: &Id, _: &Deleting) -> PortCall<()> {
            Ok(())
        }
        async fn close(&self, _: &Id) -> PortCall<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_blob_the_source_lost_is_asked_for_once() {
        let blobs = Empty::default();
        let ids = vec![format!("sha256-{}", "0".repeat(64)); 3];
        let copied = copy_blobs(&blobs, &run("a"), &run("b"), ids).await;
        assert!(copied.unwrap().is_empty());
        assert_eq!(blobs.0.into_inner(), 1);
    }

    #[test]
    fn listing_many_bytes_again_is_not_quadratic() {
        let named =
            |n| json!({ "blob": format!("sha256-{n:064x}"), "mediaType": "a/b", "size": 1 });
        let payload: Vec<Value> = (0..20_000).map(named).collect();
        let once = listing_bytes(json!({ "kind": "input.signal", "data": { "payload": payload } }));
        let from = std::time::Instant::now();
        let again = listing_bytes(once.clone());
        // Comparing each with every other took over a minute, and this takes
        // well under a second.
        assert!(from.elapsed() < std::time::Duration::from_secs(20));
        assert_eq!(again["blobs"].as_array().map(Vec::len), Some(20_000));
        assert_eq!(again, once);
    }
}
