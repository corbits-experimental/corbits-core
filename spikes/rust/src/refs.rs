//! Refs (§3.7): a value outside the event that names it, inline as
//! `text:<string>` for prose and `json:<JSON>` for anything structured.

use serde_json::Value;

use crate::event::shapes::Ref;

pub fn json_ref(value: &Value) -> Ref {
    Ref {
        reference: format!("json:{value}"),
    }
}

/// The value `reference` holds, or `None` for a scheme this reader does not
/// know or text that is not the JSON it says it is.
pub fn read_ref(reference: &str) -> Option<Value> {
    match reference.split_once(':')? {
        ("text", text) => Some(text.into()),
        ("json", json) => serde_json::from_str(json).ok(),
        _ => None,
    }
}

/// `refValue`: the value a ref names, and the ref itself for one that does
/// not read, so nothing is lost.
pub fn ref_value(reference: &Ref) -> Value {
    read_ref(&reference.reference).unwrap_or_else(|| reference.reference.clone().into())
}
