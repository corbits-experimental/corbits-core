//! Reading a value of the remote binding or of the log as its Rust type,
//! by one of two rules. A request a store takes is read leniently: a key it
//! does not declare is a newer caller's, and ignored. Every other shape is
//! closed.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::event::issues::{self, Issues};
use crate::event::number::{read_integers, write_doubles};
use crate::event::writes_back;

/// Reads a value of a closed shape: strictly, and written back to see that
/// nothing was taken for what it is not.
pub fn closed<T: DeserializeOwned + Serialize>(mut value: Value) -> Result<T, Issues> {
    read_integers(&mut value);
    issues::read::<T>(&value)?;
    // Read again as `JSON.stringify` writes it, once no integer the shape
    // types was past the safe range.
    write_doubles(&mut value);
    let read: T = issues::read(&value)?;
    let mut written =
        serde_json::to_value(&read).map_err(|error| Issues::from(error.to_string()))?;
    write_doubles(&mut written);
    writes_back(&value, &written).map_err(|error| Issues::from(error.to_string()))?;
    Ok(read)
}

/// Reads a request a store takes, such as a
/// [`ReadRequest`](crate::ports::ReadRequest) a remote executor sent.
pub fn lenient<T: DeserializeOwned>(mut value: Value) -> Result<T, Issues> {
    if !value.is_object() {
        return Err(Issues::from(String::from("must be an object")));
    }
    read_integers(&mut value);
    issues::read(&value)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::event::NewEvent;

    #[test]
    fn a_whole_number_past_the_safe_range_is_a_payloads_to_hold() {
        for number in [json!(9_007_199_254_740_993_u64), json!(1e18)] {
            let trigger = json!({ "type": "t", "payload": number });
            let event = json!({
                "v": 1, "runId": "run-1", "id": "e1", "at": "2026-01-01T00:00:00.000Z",
                "actor": { "executorId": "a", "lease": 1 }, "kind": "run.started",
                "data": { "directorRef": "d", "trigger": trigger },
            });
            assert!(closed::<NewEvent>(event).is_ok(), "{number}");
        }
        assert!(closed::<u64>(json!(9_007_199_254_740_993_u64)).is_err());
        assert!(closed::<Option<u64>>(json!(null)).is_ok());
    }
}
