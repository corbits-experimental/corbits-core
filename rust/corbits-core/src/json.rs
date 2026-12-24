//! JSON values as the protocol counts and points into them: the RFC 8785
//! canonical form (JCS), whose UTF-8 length is every size the protocol
//! names, numbers as ECMAScript writes them, and JSON Pointers.

use std::cmp::Ordering;
use std::fmt::Write as _;
use std::io::{self, Write};

use serde::Serialize;
use serde_json::ser::Formatter;
use serde_json::{Map, Value};

/// `jcs(value)`: keys in the order of their UTF-16 code units, no white
/// space, numbers and strings as ECMAScript serializes them.
///
/// It descends as deep as `value` nests, so a value from outside is bounded
/// first, as every reader of this crate does.
#[allow(clippy::missing_panics_doc, reason = "a Vec takes every write")]
pub fn jcs(value: &Value) -> String {
    let mut out = Vec::new();
    write_jcs(&mut out, value).expect("a Vec takes every write");
    String::from_utf8(out).expect("JSON text is UTF-8")
}

/// The UTF-8 bytes of `value`'s JCS: the size a node counts.
#[allow(clippy::missing_panics_doc, reason = "a count takes every write")]
pub fn jcs_bytes(value: &Value) -> usize {
    let mut count = Count(0);
    write_jcs(&mut count, value).expect("a count takes every write");
    count.0
}

/// Counts what is written to it.
struct Count(usize);

impl Write for Count {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn write_jcs(out: &mut impl Write, value: &Value) -> io::Result<()> {
    match value {
        // serde_json escapes what `JSON.stringify` does, and as it does.
        Value::Null | Value::Bool(_) | Value::String(_) | Value::Number(_) => {
            write_ecmascript(out, value)
        }
        Value::Array(items) => {
            out.write_all(b"[")?;
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.write_all(b",")?;
                }
                write_jcs(out, item)?;
            }
            out.write_all(b"]")
        }
        Value::Object(map) => {
            out.write_all(b"{")?;
            for (i, key) in sorted_keys(map).into_iter().enumerate() {
                if i > 0 {
                    out.write_all(b",")?;
                }
                write_ecmascript(out, key)?;
                out.write_all(b":")?;
                write_jcs(out, &map[key])?;
            }
            out.write_all(b"}")
        }
    }
}

/// `value` as `JSON.stringify` writes it, keys in the order the value has
/// them, but those that are array indices first and ascending, as a
/// JavaScript object holds them. `serde_json`'s own text differs in its
/// numbers: `1.0`, `1e-6`.
pub(crate) fn stringify(value: &Value) -> String {
    let mut out = Vec::new();
    let held = has_index(value).then(|| indices_first(value.clone()));
    let value = held.as_ref().unwrap_or(value);
    write_ecmascript(&mut out, value).expect("a Vec takes every write");
    String::from_utf8(out).expect("JSON text is UTF-8")
}

/// The array index a key spells, if it does.
pub(crate) fn index(key: &str) -> Option<u32> {
    let index: u32 = key.parse().ok().filter(|n| *n < u32::MAX)?;
    (index.to_string() == key).then_some(index)
}

fn has_index(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(has_index),
        Value::Object(map) => map
            .iter()
            .any(|(key, value)| index(key).is_some() || has_index(value)),
        _ => false,
    }
}

fn indices_first(value: Value) -> Value {
    match value {
        Value::Array(items) => items.into_iter().map(indices_first).collect(),
        Value::Object(map) => {
            let mut fields: Vec<(String, Value)> = map.into_iter().collect();
            fields.sort_by_key(|(key, _)| index(key).map_or((1, 0), |n| (0, n)));
            let fields = fields.into_iter();
            let fields = fields.map(|(key, value)| (key, indices_first(value)));
            Value::Object(fields.collect())
        }
        other => other,
    }
}

fn write_ecmascript(out: &mut impl Write, value: &(impl Serialize + ?Sized)) -> io::Result<()> {
    let mut serializer = serde_json::Serializer::with_formatter(out, EcmaScript);
    value.serialize(&mut serializer).map_err(io::Error::from)
}

/// Every number as the double it is in JavaScript, which is an integer's
/// own digits up to 2^53.
struct EcmaScript;

impl Formatter for EcmaScript {
    fn write_f64<W: ?Sized + Write>(&mut self, out: &mut W, number: f64) -> io::Result<()> {
        out.write_all(write_number(number).as_bytes())
    }

    #[allow(clippy::cast_precision_loss, reason = "the nearest double is meant")]
    fn write_u64<W: ?Sized + Write>(&mut self, out: &mut W, number: u64) -> io::Result<()> {
        self.write_f64(out, number as f64)
    }

    #[allow(clippy::cast_precision_loss, reason = "the nearest double is meant")]
    fn write_i64<W: ?Sized + Write>(&mut self, out: &mut W, number: i64) -> io::Result<()> {
        self.write_f64(out, number as f64)
    }
}

/// An object's keys in JCS order, which is not the order of their UTF-8:
/// a character past the BMP is written with surrogates, below U+E000.
pub(crate) fn sorted_keys(map: &Map<String, Value>) -> Vec<&String> {
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort_by(|a, b| utf16_order(a, b));
    keys
}

fn utf16_order(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `Number.prototype.toString` of a finite double.
pub(crate) fn write_number(number: f64) -> String {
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

/// `path` as RFC 6901 spells it: one with no `/` names the whole value, as
/// the empty pointer does.
fn pointer(path: &str) -> &str {
    path.find('/').map_or("", |at| &path[at..])
}

/// The value at the JSON Pointer `path`, when there is one.
pub(crate) fn value_at<'a>(data: &'a Value, path: &str) -> Option<&'a Value> {
    data.pointer(pointer(path))
}

/// Puts `value` at `path` when `data` has a value there, and answers whether
/// it had. It makes no position: a path in a log is its writer's, and one a
/// thousand keys long would make a value that deep.
pub(crate) fn replace_at(data: &mut Value, path: &str, value: Value) -> bool {
    let position = data.pointer_mut(pointer(path));
    position.map(|at| *at = value).is_some()
}

/// An object of the keys that have a value.
pub(crate) fn object<const N: usize>(pairs: [(&str, Option<Value>); N]) -> Value {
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
pub(crate) fn to_json(value: &impl Serialize) -> Value {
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

    #[test]
    fn text_is_what_json_stringify_writes() {
        let text = r#"{"b":[1.0,1e20,9007199254740992,0.000001],"a":-0.0}"#;
        let value: Value = serde_json::from_str(text).unwrap();
        let numbers = "[1,100000000000000000000,9007199254740992,0.000001]";
        let canonical = format!(r#"{{"a":0,"b":{numbers}}}"#);
        assert_eq!(stringify(&value["b"]), numbers);
        assert_eq!(jcs(&value), canonical);
        assert_eq!(jcs_bytes(&value), canonical.len());
        let past = Value::from(9_007_199_254_740_993_u64);
        assert_eq!(stringify(&past), "9007199254740992");
    }

    #[test]
    fn replaces_only_what_is_there() {
        let mut data = serde_json::json!({ "a": [1, 2], "b/c": 3 });
        assert!(replace_at(&mut data, "/a/1", "x".into()));
        assert!(replace_at(&mut data, "/b~1c", "y".into()));
        let after = data.clone();
        for path in ["/a/2", "/a/01", "/a/+1", "/d", "/b~1c/d"] {
            assert!(!replace_at(&mut data, path, Value::Null), "{path}");
        }
        assert!(!replace_at(&mut data, &"/a".repeat(100_000), Value::Null));
        assert_eq!(data, after);
        assert_eq!(data, serde_json::json!({ "a": [1, "x"], "b/c": "y" }));
    }
}
