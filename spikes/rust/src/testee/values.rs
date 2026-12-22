//! Values, their names, sizes and codecs, and the names of runs' parts.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use serde::Deserialize;
use serde_json::{json, Value};

use super::{read, refused, Shown, Subject};
use crate::blobs::bytes::listing_bytes;
use crate::blobs::payload_paths;
use crate::blobs::spill::{fill, too_large, SPILL_OVER_BYTES};
use crate::blobs::store::{blob_name, served_range, ByteRange};
use crate::codec::{cbor, json as json_codec, Fault};
use crate::event::shapes::Ref;
use crate::event::IsoTime;
use crate::frames::Frame;
use crate::hex;
use crate::json::{jcs, jcs_bytes, with_value};
use crate::name;
use crate::refs::{json_ref, read_ref, ref_value};
use crate::sha256::sha256;
use crate::time::instant_ms;
use crate::transport::{endpoint_refusal, is_bearer_token, EndpointOptions};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("blobs.name", blob_named),
    ("blobs.servedRange", range),
    ("blobs.listed", |given| {
        Ok(listing_bytes(given["event"].clone()))
    }),
    ("value.size", size),
    ("value.positions", |given| Ok(json!(payload_paths(given)))),
    ("value.too-large", fits),
    ("value.ref-of", ref_of),
    ("value.ref", referenced),
    ("reading.fill", filled),
    ("codec.json.decode", |given| {
        decoded(given, json_codec::decode)
    }),
    ("codec.cbor.decode", |given| decoded(given, cbor::decode)),
    ("codec.cbor.encode", |given| {
        Ok(json!({ "hex": hex::encode(&cbor::encode(given)) }))
    }),
    ("codec.round-trip", round_trip),
    ("name.judge", |given| {
        let refusal = judged(given)?;
        Ok(refusal.map_or(json!("accepted"), |refusal| refused(refusal.reason.code())))
    }),
    ("name.message", |given| {
        Ok(json!(judged(given)?.map(|refusal| refusal.to_string())))
    }),
    ("name.word", word),
    ("name.match", matched),
    ("transport.endpoint", endpoint),
    ("transport.endpoint-message", |given| {
        let given = given["endpoint"].as_str().unwrap_or_default();
        let refusal = endpoint_refusal(given, &EndpointOptions::default());
        Ok(json!(refusal.map(|refusal| refusal.message)))
    }),
    ("transport.token", |given| {
        Ok(json!(is_bearer_token(given.as_str().unwrap_or_default())))
    }),
    ("transport.frame", frame),
    ("port.envelope-hash", |given| {
        let envelope = given["envelope"].as_str().unwrap_or_default();
        Ok(json!(hex::encode(&sha256(envelope.as_bytes()))))
    }),
    ("clock.instant", |given| {
        Ok(json!(instant_ms(&read::<IsoTime>(&given["iso"])?)))
    }),
];

pub(super) fn bytes(given: &Value) -> Result<Vec<u8>, String> {
    let text = given.as_str().unwrap_or_default();
    hex::decode(text).ok_or_else(|| format!("{given} is not hex"))
}

fn blob_named(given: &Value) -> Shown {
    let content = bytes(&given["content"])?;
    let mut stored = bytes(&given["salt"])?;
    stored.extend(&content);
    Ok(json!({ "blob": blob_name(&stored), "size": content.len() }))
}

fn range(given: &Value) -> Shown {
    let size: u64 = read(&given["size"])?;
    let range: Option<ByteRange> = read(&given["range"])?;
    Ok(json!(served_range(size, range)))
}

fn size(given: &Value) -> Shown {
    let raw = given["raw"].as_str().unwrap_or_default();
    let value = json_codec::decode(raw.as_bytes()).map_err(|fault| fault.to_string())?;
    let bytes = jcs_bytes(&value);
    Ok(json!({ "jcs": jcs(&value), "bytes": bytes, "spills": bytes > SPILL_OVER_BYTES }))
}

#[derive(Deserialize)]
struct SizeGiven {
    event: Value,
    #[serde(default)]
    pad: Option<Pad>,
    #[serde(default)]
    over: Option<usize>,
    #[serde(default)]
    room: Option<usize>,
}

/// A long text a row asks for at a path instead of spelling it out.
#[derive(Deserialize)]
struct Pad {
    path: String,
    chars: usize,
}

fn fits(given: &Value) -> Shown {
    let SizeGiven {
        mut event,
        pad,
        over,
        room,
    } = read(given)?;
    if let Some(Pad { path, chars }) = pad {
        event = with_value(event, &path, "x".repeat(chars).into());
    }
    Ok(match too_large(&event, over, room.unwrap_or(0)) {
        None => json!("fits"),
        Some(why) => json!({ "tooLarge": why }),
    })
}

fn ref_of(given: &Value) -> Shown {
    Ok(json!(match given.get("text").and_then(Value::as_str) {
        Some(text) => Ref::text(text),
        None => json_ref(&given["json"]),
    }))
}

fn referenced(given: &Value) -> Shown {
    let Some(reference) = given.get("ref").and_then(Value::as_str) else {
        return Ok(json!({ "value": null }));
    };
    let value = ref_value(&Ref {
        reference: reference.into(),
    });
    Ok(match read_ref(reference) {
        Some(read) => json!({ "read": read, "value": value }),
        None => json!({ "unread": true, "value": value }),
    })
}

fn filled(given: &Value) -> Shown {
    let events: Vec<Value> = read(&given["events"])?;
    let mut stored = std::collections::HashMap::new();
    for (blob, content) in given["blobs"].as_object().into_iter().flatten() {
        stored.insert(blob.clone(), bytes(content)?);
    }
    let read = fill(&events, |blob: &str| stored.get(blob).cloned());
    Ok(match read {
        Ok((events, absent)) => json!({ "events": events, "absent": absent }),
        Err(_) => json!({ "threw": true }),
    })
}

fn decoded(given: &Value, decode: fn(&[u8]) -> Result<Value, Fault>) -> Shown {
    Ok(match decode(&bytes(&given["hex"])?) {
        Ok(value) => json!({ "jcs": jcs(&value) }),
        Err(fault) => refused(&fault.to_string()),
    })
}

fn round_trip(given: &Value) -> Shown {
    let as_json = json_codec::decode(&json_codec::encode(given)).map_err(|e| e.to_string())?;
    let as_cbor = cbor::decode(&cbor::encode(given)).map_err(|e| e.to_string())?;
    let (as_json, as_cbor) = (jcs(&as_json), jcs(&as_cbor));
    if as_json != as_cbor {
        return Err(format!("json gives {as_json}, cbor {as_cbor}"));
    }
    Ok(json!(as_json))
}

fn judged(given: &Value) -> Result<Option<name::NameRefusal>, String> {
    let value = given["value"].as_str().unwrap_or_default();
    match given["grammar"].as_str().unwrap_or_default() {
        "name" => Ok(name::name_refusal(value)),
        "pattern" => Ok(name::pattern_refusal(value)),
        "word pattern" => Ok(name::word_pattern_refusal(value)),
        other => Err(format!("no grammar {other}")),
    }
}

fn word(given: &Value) -> Shown {
    Ok(match name::parse_word(given.as_str().unwrap_or_default()) {
        Ok(word) => json!(word),
        Err(refusal) => refused(refusal.reason.code()),
    })
}

fn matched(given: &Value) -> Shown {
    let text = |key: &str| given[key].as_str().unwrap_or_default();
    let matches = if given["grammar"] == "name" {
        name::match_name
    } else {
        name::match_word
    };
    Ok(json!(matches(text("pattern"), text("value"))))
}

fn endpoint(given: &Value) -> Shown {
    let endpoint = given["endpoint"].as_str().unwrap_or_default();
    let options = EndpointOptions::from_json(given);
    Ok(match endpoint_refusal(endpoint, &options) {
        None => json!("accepted"),
        Some(refusal) => refused(refusal.reason),
    })
}

fn frame(given: &Value) -> Shown {
    let wire = bytes(&given["hex"])?;
    let Ok(read) = Frame::decode(&wire) else {
        return Ok(refused("malformed"));
    };
    let again = read.encode().map_err(|error| error.to_string())?;
    if again != wire {
        return Err(format!("the frame encodes back as {}", hex::encode(&again)));
    }
    Ok(match read {
        Frame::Call {
            id,
            operation,
            media_type,
            token,
            body,
        } => json!({
            "type": "call", "id": id, "operation": operation, "mediaType": media_type,
            "token": token, "body": hex::encode(&body),
        }),
        Frame::Answer {
            id,
            status,
            media_type,
            body,
        } => json!({
            "type": "answer", "id": id, "status": status, "mediaType": media_type,
            "body": hex::encode(&body),
        }),
        Frame::Cancel { id } => json!({ "type": "cancel", "id": id }),
        Frame::Data { id, bytes } => {
            json!({ "type": "data", "id": id, "bytes": hex::encode(&bytes) })
        }
    })
}
