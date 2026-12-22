//! Reading a closed shape and naming every key it does not take, as
//! `parseEvent`, `invalid-commands` and `invalid-output` name them
//! (`data.customer must be removed`, §8.2).

use std::fmt;

use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_path_to_error::Segment;

/// Why a value is not of its shape: one line per problem, each naming the
/// key it is at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issues(Vec<String>);

impl Issues {
    /// The same problems, each key named from `parent` down:
    /// `x must be removed` under `input` is `input.x must be removed`.
    pub fn under(self, parent: &str) -> Self {
        Self(
            self.0
                .into_iter()
                .map(|issue| {
                    let joint = if issue.starts_with('[') { "" } else { "." };
                    format!("{parent}{joint}{issue}")
                })
                .collect(),
        )
    }
}

impl Issues {
    pub fn lines(self) -> Vec<String> {
        self.0
    }
}

impl From<String> for Issues {
    fn from(issue: String) -> Self {
        Self(vec![issue])
    }
}

/// `path` as a reader writes it: `answer.content[0].source`.
fn spelled(path: &[String]) -> String {
    let mut spelled = String::new();
    for key in path {
        if key.starts_with('[') || spelled.is_empty() {
            spelled.push_str(key);
        } else {
            spelled.push('.');
            spelled.push_str(key);
        }
    }
    spelled
}

/// An error under `key` of a value serde reads without telling where it is,
/// as an untagged or an internally tagged one: the message carries the rest
/// of the path, which `read` joins to what it knows.
pub(crate) fn within<E: serde::de::Error>(key: &str, error: impl fmt::Display) -> E {
    let error = error.to_string();
    if error.starts_with('.') || error.starts_with('[') {
        E::custom(format!("{key}{error}"))
    } else {
        E::custom(format!("{key}: {error}"))
    }
}

/// serde's words for a value of another type, with what was there.
fn retold(message: String, value: Option<&Value>) -> String {
    let expected =
        (message.strip_prefix("invalid type: ")).and_then(|rest| rest.split_once(", expected "));
    let Some((_, expected)) = expected else {
        return message;
    };
    let was = match value {
        None => return message,
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "a boolean",
        Some(Value::Number(_)) => "a number",
        Some(Value::String(_)) => "a string",
        Some(Value::Array(_)) => "an array",
        Some(Value::Object(_)) => "an object",
    };
    format!("must be {expected} (was {was})")
}

impl fmt::Display for Issues {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.join("; "))
    }
}

impl std::error::Error for Issues {}

/// Reads `value` as a `T`. serde stops at the first problem, so each key the
/// shape does not take is named, taken out and the value read again, until
/// it reads or a problem of another kind is met.
pub fn read<T: DeserializeOwned>(mut value: Value) -> Result<T, Issues> {
    let mut issues = Vec::new();
    loop {
        let error = match serde_path_to_error::deserialize(value.clone()) {
            Ok(read) if issues.is_empty() => return Ok(read),
            Ok(_) => return Err(Issues(issues)),
            Err(error) => error,
        };
        let mut path: Vec<String> = (error.path().iter())
            .filter_map(|segment| match segment {
                Segment::Map { key } => Some(key.clone()),
                Segment::Seq { index } => Some(format!("[{index}]")),
                Segment::Enum { .. } | Segment::Unknown => None,
            })
            .collect();
        // serde says which key only in its message.
        let message = error.inner().to_string();
        if let Some(key) = quoted_after(&message, "unknown field `") {
            if path.last().map(String::as_str) != Some(key) {
                path.push(key.to_string());
            }
            issues.push(format!("{} must be removed", spelled(&path)));
            if remove(&mut value, &path) {
                continue;
            }
            return Err(Issues(issues));
        }
        if let Some(key) = quoted_after(&message, "missing field `") {
            path.push(key.to_string());
            issues.push(format!("{} is required", spelled(&path)));
        } else {
            let message = retold(message, at(&value, &path));
            let path = spelled(&path);
            issues.push(if path.is_empty() {
                message.trim_start_matches('.').to_string()
            } else if message.starts_with('.') || message.starts_with('[') {
                format!("{path}{message}")
            } else {
                format!("{path}: {message}")
            });
        }
        return Err(Issues(issues));
    }
}

fn quoted_after<'a>(message: &'a str, prefix: &str) -> Option<&'a str> {
    message.strip_prefix(prefix)?.split('`').next()
}

fn index(key: &str) -> Option<usize> {
    key.strip_prefix('[')?.strip_suffix(']')?.parse().ok()
}

fn at<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(value, |at, key| match at {
        Value::Object(map) => map.get(key),
        Value::Array(items) => items.get(index(key)?),
        _ => None,
    })
}

/// Takes the key at `path` out of `value`; false when nothing is there.
fn remove(value: &mut Value, path: &[String]) -> bool {
    let Some((key, parents)) = path.split_last() else {
        return false;
    };
    let mut at = value;
    for parent in parents {
        let next = match at {
            Value::Object(map) => map.get_mut(parent),
            Value::Array(items) => index(parent).and_then(|i| items.get_mut(i)),
            _ => None,
        };
        let Some(next) = next else { return false };
        at = next;
    }
    match at {
        Value::Object(map) => map.remove(key).is_some(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::json;

    use super::*;

    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code, reason = "only read")]
    struct Outer {
        inner: Inner,
    }

    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code, reason = "only read")]
    struct Inner {
        name: String,
        count: u64,
    }

    #[test]
    fn names_every_key_it_does_not_take_and_the_first_other_problem() {
        let cases = [
            (json!({ "inner": { "name": "a", "count": 1 } }), None),
            (
                json!({ "inner": { "name": "a", "count": 1, "x": 1, "y": 2 } }),
                Some("inner.x must be removed; inner.y must be removed"),
            ),
            (
                json!({ "inner": { "name": "a", "sku": 1 } }),
                Some("inner.sku must be removed; inner.count is required"),
            ),
            (
                json!({ "inner": { "name": 3, "count": 1 } }),
                Some("inner.name: must be a string (was a number)"),
            ),
        ];
        for (value, expected) in cases {
            let issues = read::<Outer>(value).err().map(|issues| issues.to_string());
            assert_eq!(issues.as_deref(), expected);
        }
    }
}
