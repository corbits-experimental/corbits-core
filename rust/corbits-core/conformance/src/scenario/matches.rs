//! How a pattern of a scenario is held against what a decision was given.

use serde_json::Value;

/// `{ "$text": [parts] }` is any string holding each part and
/// `{ "$exact": value }` is `value` with no key more. With `partial`, an
/// object needs only the keys `expected` names, at any depth; an array is
/// always whole, item for item.
pub fn matches(actual: &Value, expected: &Value, partial: bool) -> bool {
    match expected {
        Value::Object(pattern) => {
            if let Some((key, value)) = pattern.iter().next().filter(|_| pattern.len() == 1) {
                match (key.as_str(), value) {
                    ("$text", Value::Array(parts)) => {
                        let holds = |text: &str| {
                            let mut parts = parts.iter().filter_map(Value::as_str);
                            parts.all(|part| text.contains(part))
                        };
                        return actual.as_str().is_some_and(holds);
                    }
                    ("$exact", value) => return matches(actual, value, false),
                    _ => {}
                }
            }
            let Value::Object(actual) = actual else {
                return false;
            };
            (partial || actual.len() == pattern.len())
                && (pattern.iter()).all(|(key, expected)| {
                    let held = actual.get(key);
                    held.is_some_and(|actual| matches(actual, expected, partial))
                })
        }
        Value::Array(items) => {
            let same = |actual: &Vec<Value>| {
                let mut pairs = actual.iter().zip(items);
                actual.len() == items.len() && pairs.all(|(a, e)| matches(a, e, partial))
            };
            actual.as_array().is_some_and(same)
        }
        _ => actual == expected,
    }
}
