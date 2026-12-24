//! JSON as the subjects build and show it.

use serde::Serialize;
use serde_json::{Map, Value};

/// An object of the keys that have a value.
pub(crate) fn object<const N: usize>(pairs: [(&str, Option<Value>); N]) -> Value {
    let held = |(key, value): (&str, Option<Value>)| Some((key.to_string(), value?));
    Value::Object(pairs.into_iter().filter_map(held).collect())
}

/// A shape of the library as JSON.
pub(crate) fn to_json(value: &impl Serialize) -> Value {
    serde_json::to_value(value).expect("a protocol shape is always JSON")
}

/// `data` with `value` at the JSON Pointer `path`, making the objects on
/// the way there, as a row's padding asks.
pub(crate) fn with_value(mut data: Value, path: &str, value: Value) -> Value {
    let mut at = &mut data;
    for key in path.split('/').skip(1) {
        let key = key.replace("~1", "/").replace("~0", "~");
        at = match at {
            Value::Array(items) => {
                let Some(item) = key.parse::<usize>().ok().and_then(|i| items.get_mut(i)) else {
                    return data;
                };
                item
            }
            other => {
                if !other.is_object() {
                    *other = Value::Object(Map::new());
                }
                &mut other[key]
            }
        };
    }
    *at = value;
    data
}
