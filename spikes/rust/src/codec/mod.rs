//! How a value of the remote binding travels as bytes. The model is the
//! JSON data model narrowed: finite doubles, strings of Unicode scalar
//! values, objects with unique keys, nested at most `MAX_DEPTH` deep.
//! Decoding refuses what the model lacks, so no codec carries a value the
//! other cannot.

pub mod cbor;
pub mod json;

use serde_json::{Map, Number, Value};

/// Why bytes are no value of the model.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Fault {
    #[error("malformed")]
    Malformed,
    #[error("too-deep")]
    TooDeep,
    #[error("duplicate-key")]
    DuplicateKey,
    #[error("not-in-model")]
    NotInModel,
}

/// An entry of an object being read, refused if its key was read already.
fn add_entry(map: &mut Map<String, Value>, key: String, value: Value) -> Result<(), Fault> {
    if map.contains_key(&key) {
        return Err(Fault::DuplicateKey);
    }
    map.insert(key, value);
    Ok(())
}

/// A number read from the wire, as the model holds it: finite, and -0 as 0.
fn model_number(number: f64) -> Result<Value, Fault> {
    let number = if number == 0.0 { 0.0 } else { number };
    let mut value = Number::from_f64(number)
        .map(Value::Number)
        .ok_or(Fault::NotInModel)?;
    crate::event::number::read_integers(&mut value);
    Ok(value)
}
