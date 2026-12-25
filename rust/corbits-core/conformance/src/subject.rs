//! What a subject is: a function from what a row gives to what it shows, and
//! the few ways they all read the one and write the other.

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use corbits_core::event::Failure;

/// What a subject shows, or what it threw.
pub type Shown = Result<Value, String>;
pub type Subject = fn(&Value) -> Shown;

/// The name `hello` answers.
pub const IMPLEMENTATION: &str = "rust";

pub fn read<T: DeserializeOwned>(given: &Value) -> Result<T, String> {
    serde_json::from_value(given.clone()).map_err(|error| format!("given: {error}"))
}

/// A text a row gives, so that a field it does not have is said and not
/// asked of the library as an empty one.
pub fn text<'a>(given: &'a Value, field: &str) -> Result<&'a str, String> {
    let held = given.get(field).and_then(Value::as_str);
    held.ok_or_else(|| format!("given: {field} is not a text"))
}

pub fn refused(code: &str) -> Value {
    json!({ "refused": { "code": code } })
}

/// A failure by its code, `null` for one that has none.
pub fn failed(failure: &Failure) -> Value {
    json!({ "refused": { "code": failure.code() } })
}
