//! JSON values as the protocol counts and points into them: the RFC 8785
//! canonical form (JCS), whose UTF-8 length is every size the protocol
//! names, numbers as ECMAScript writes them, and JSON Pointers.

use std::cmp::Ordering;
use std::fmt::Write;

use serde_json::{Map, Value};

/// `jcs(value)`: keys in the order of their UTF-16 code units, no white
/// space, numbers and strings as ECMAScript serializes them.
pub fn jcs(value: &Value) -> String {
    let mut out = String::new();
    write_jcs(&mut out, value);
    out
}

/// The UTF-8 bytes of `value`'s JCS: the size a node counts.
pub fn jcs_bytes(value: &Value) -> usize {
    jcs(value).len()
}

fn write_jcs(out: &mut String, value: &Value) {
    match value {
        Value::Number(number) => out.push_str(&write_number(number.as_f64().unwrap_or(f64::NAN))),
        // serde_json escapes what `JSON.stringify` does, and as it does.
        Value::Null | Value::Bool(_) | Value::String(_) => out.push_str(&value.to_string()),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_jcs(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (i, key) in sorted_keys(map).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_jcs(out, &Value::String(key.clone()));
                out.push(':');
                write_jcs(out, &map[key]);
            }
            out.push('}');
        }
    }
}

/// An object's keys in JCS order, which is not the order of their UTF-8:
/// a character past the BMP is written with surrogates, below U+E000.
pub fn sorted_keys(map: &Map<String, Value>) -> Vec<&String> {
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort_by(|a, b| utf16_order(a, b));
    keys
}

pub fn utf16_order(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `Number.prototype.toString` of a finite double.
pub fn write_number(number: f64) -> String {
    if number == 0.0 {
        return "0".into();
    }
    // `{:e}` gives the shortest digits that read back, as ECMAScript asks.
    let scientific = format!("{:e}", number.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let exponent: i32 = exponent.parse().unwrap_or_default();
    let count = i32::try_from(digits.len()).unwrap_or(i32::MAX);
    let mut out = String::from(if number < 0.0 { "-" } else { "" });
    let zeros = |n: i32| "0".repeat(usize::try_from(n).unwrap_or_default());
    let at = |n: i32| digits.split_at(usize::try_from(n).unwrap_or_default());
    match exponent {
        0..=20 if count <= exponent + 1 => {
            out.push_str(&digits);
            out.push_str(&zeros(exponent + 1 - count));
        }
        0..=20 => {
            let (whole, rest) = at(exponent + 1);
            let _ = write!(out, "{whole}.{rest}");
        }
        -7..=-1 if exponent > -7 => {
            let _ = write!(out, "0.{}{digits}", zeros(-exponent - 1));
        }
        _ => {
            let (first, rest) = at(1);
            let point = if rest.is_empty() { "" } else { "." };
            let sign = if exponent < 0 { '-' } else { '+' };
            let _ = write!(out, "{first}{point}{rest}e{sign}{}", exponent.abs());
        }
    }
    out
}

/// The longest prefix of `items` whose JCS sums to at most `max_bytes`, and
/// never less than the first item, so a reader with a bounded buffer always
/// makes progress.
pub fn within_bytes(items: Vec<Value>, max_bytes: Option<u64>) -> Vec<Value> {
    let Some(max) = max_bytes else { return items };
    let mut total = 0;
    items
        .into_iter()
        .enumerate()
        .take_while(|(i, item)| {
            total += jcs_bytes(item) as u64;
            *i == 0 || total <= max
        })
        .map(|(_, item)| item)
        .collect()
}

/// RFC 6901: `~1` is `/` and `~0` is `~` in a key.
fn keys(path: &str) -> impl Iterator<Item = String> + '_ {
    path.split('/')
        .skip(1)
        .map(|key| key.replace("~1", "/").replace("~0", "~"))
}

/// The value at the JSON Pointer `path`, when there is one. A path with no
/// `/` names `data` itself, as the empty pointer does.
pub fn value_at<'a>(data: &'a Value, path: &str) -> Option<&'a Value> {
    data.pointer(path.find('/').map_or("", |at| &path[at..]))
}

/// `data` with `value` at `path`, making the objects on the way there.
pub fn with_value(mut data: Value, path: &str, value: Value) -> Value {
    let mut at = &mut data;
    for key in keys(path) {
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

/// An object of the keys that have a value.
pub fn object<const N: usize>(pairs: [(&str, Option<Value>); N]) -> Value {
    Value::Object(
        pairs
            .into_iter()
            .filter_map(|(key, value)| Some((key.to_string(), value?)))
            .collect(),
    )
}

/// A protocol shape as JSON.
///
/// # Panics
///
/// Never for a protocol shape: each is a struct, a string or a list.
pub fn to_json(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("a protocol shape is always JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_ecmascript_writes_them() {
        for (number, written) in [
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1, "0.1"),
            (1e21, "1e+21"),
            (1.25e21, "1.25e+21"),
            (123e18, "123000000000000000000"),
            (1e-6, "0.000001"),
            (1.5e-7, "1.5e-7"),
            (-0.0, "0"),
        ] {
            assert_eq!(write_number(number), written);
        }
    }
}
