//! Reading a closed shape and naming every key it does not take, as
//! `parseEvent`, `invalid-commands` and `invalid-output` name them
//! (`data.customer must be removed`, §8.2).

use std::borrow::Cow;
use std::fmt;

use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_path_to_error::Segment;

/// The most problems one reading names. Each unknown key costs a reading of
/// the whole value, so without a bound a small value of many keys would take
/// time quadratic in its size.
const MAX_ISSUES: usize = 32;

/// What is wrong at one place of a value.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum IssueKind {
    /// The shape has no such key.
    Unknown,
    /// The shape requires the key, and it is absent.
    Missing,
    /// The value there is not one the shape takes, and why.
    Invalid(String),
}

/// One problem of a value, and where in the value it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    path: String,
    kind: IssueKind,
}

impl Issue {
    pub(crate) fn new(path: impl Into<String>, kind: IssueKind) -> Self {
        let path = path.into();
        Self { path, kind }
    }

    pub(crate) fn invalid(path: impl Into<String>, why: impl Into<String>) -> Self {
        Self::new(path, IssueKind::Invalid(why.into()))
    }

    /// Where the problem is, as `answer.content[0].source`; empty when it is
    /// of the value as a whole.
    pub fn path(&self) -> &str {
        &self.path
    }

    /// What the problem is.
    pub fn kind(&self) -> &IssueKind {
        &self.kind
    }
}

impl fmt::Display for Issue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = &self.path;
        match &self.kind {
            IssueKind::Unknown => write!(f, "{path} must be removed"),
            IssueKind::Missing => write!(f, "{path} is required"),
            IssueKind::Invalid(why) if path.is_empty() => f.write_str(why),
            IssueKind::Invalid(why) => write!(f, "{path}: {why}"),
        }
    }
}

/// Why a value is not of its shape: every problem found, each with the place
/// it is at. Displayed as one line, the problems joined by `; `.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issues(Vec<Issue>);

impl Issues {
    /// The same problems, each key named from `parent` down:
    /// `x must be removed` under `input` is `input.x must be removed`.
    pub fn under(mut self, parent: &str) -> Self {
        for issue in &mut self.0 {
            let joint = if issue.path.is_empty() || issue.path.starts_with('[') {
                ""
            } else {
                "."
            };
            issue.path = format!("{parent}{joint}{}", issue.path);
        }
        self
    }

    /// The problems, in the order they were found.
    pub fn iter(&self) -> std::slice::Iter<'_, Issue> {
        self.0.iter()
    }

    /// Each problem as its own line.
    pub fn lines(&self) -> Vec<String> {
        self.iter().map(Issue::to_string).collect()
    }
}

impl<'a> IntoIterator for &'a Issues {
    type Item = &'a Issue;
    type IntoIter = std::slice::Iter<'a, Issue>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl IntoIterator for Issues {
    type Item = Issue;
    type IntoIter = std::vec::IntoIter<Issue>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.into_iter()
    }
}

impl From<Issue> for Issues {
    fn from(issue: Issue) -> Self {
        Self(vec![issue])
    }
}

/// A problem of the value as a whole.
impl From<String> for Issues {
    fn from(why: String) -> Self {
        Issue::invalid("", why).into()
    }
}

impl From<&str> for Issues {
    fn from(why: &str) -> Self {
        why.to_string().into()
    }
}

impl fmt::Display for Issues {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.lines().join("; "))
    }
}

impl std::error::Error for Issues {}

/// `path` as a reader writes it: `answer.content[0].source`.
fn spelled(path: &[String]) -> String {
    let mut spelled = String::new();
    for key in path {
        if !key.starts_with('[') && !spelled.is_empty() {
            spelled.push('.');
        }
        spelled.push_str(key);
    }
    spelled
}

/// Where a typed reading stopped, and serde's words for why.
struct Fault {
    /// The value at fault, or for an unknown or a missing key the object it
    /// is of.
    path: Vec<String>,
    /// The key the shape does not take.
    unknown: Option<String>,
    message: String,
}

impl Fault {
    fn issue(&self) -> Issue {
        let at = |key: &str| spelled(&[self.path.as_slice(), &[key.to_string()]].concat());
        if let Some(key) = &self.unknown {
            return Issue::new(at(key), IssueKind::Unknown);
        }
        let missing = self.message.strip_prefix("missing field `");
        match missing.and_then(|rest| rest.split('`').next()) {
            Some(key) => Issue::new(at(key), IssueKind::Missing),
            None => Issue::invalid(spelled(&self.path), retold(&self.message)),
        }
    }
}

/// Reads `value` once, by reference: a copy is made only of what the shape
/// keeps.
fn attempt<T: DeserializeOwned>(value: &Value) -> Result<T, Fault> {
    let (mut path, message) = match serde_path_to_error::deserialize(value) {
        Ok(read) => return Ok(read),
        Err(error) => (segments(error.path()), error.inner().to_string()),
    };
    let (inner, message) = split_path(&message);
    let is_told = !inner.is_empty();
    path.extend(inner);
    let mut fault = Fault {
        path,
        unknown: None,
        message: message.to_string(),
    };
    if let Some((of_parent, key)) = unknown_key::<T>(value, &fault, is_told) {
        if of_parent {
            fault.path.pop();
        }
        fault.unknown = Some(key);
    }
    Err(fault)
}

fn segments(path: &serde_path_to_error::Path) -> Vec<String> {
    path.iter()
        .filter_map(|segment| match segment {
            Segment::Map { key } => Some(key.clone()),
            Segment::Seq { index } => Some(format!("[{index}]")),
            Segment::Enum { .. } | Segment::Unknown => None,
        })
        .collect()
}

/// The key an `unknown field` message names, and whether it is the last of
/// the fault's path rather than a key of the value there. serde says which
/// key only in its message, where a key that holds a backtick has no clear
/// end, so the key is looked up in the value. `is_told` says the path came
/// with the message, which leads to the object itself.
fn unknown_key<T: DeserializeOwned>(
    value: &Value,
    fault: &Fault,
    is_told: bool,
) -> Option<(bool, String)> {
    let named = fault.message.strip_prefix("unknown field `")?;
    let is_named = |key: &&String| {
        let rest = named.strip_prefix(key.as_str());
        rest.is_some_and(|rest| rest.starts_with("`, "))
    };
    let inside = at(value, &fault.path)
        .and_then(Value::as_object)
        .and_then(|map| map.keys().filter(is_named).max_by_key(|key| key.len()));
    let last = fault.path.last().filter(is_named).filter(|_| !is_told);
    match (inside, last) {
        (Some(key), None) => Some((false, key.clone())),
        (None, Some(key)) => Some((true, key.clone())),
        // `x` at `x`: with nothing under it, the same fault is the key's own.
        (Some(key), Some(_)) => Some((stops_alike_without::<T>(value, fault), key.clone())),
        (None, None) => None,
    }
}

fn stops_alike_without<T: DeserializeOwned>(value: &Value, fault: &Fault) -> bool {
    let mut without = value.clone();
    if let Some(at) = at_mut(&mut without, &fault.path) {
        *at = Value::Null;
    }
    let again = serde_path_to_error::deserialize::<_, T>(&without).err();
    again.is_some_and(|error| error.inner().to_string() == fault.message)
}

/// Reads the value under `key`, spelled `.source` or `[0]`, of a value serde
/// reads without telling where it is, as an untagged or an internally tagged
/// one: the message carries the rest of the path, which `read` joins to what
/// it knows.
pub(crate) fn nested<T: DeserializeOwned, E: serde::de::Error>(
    key: &str,
    value: &Value,
) -> Result<T, E> {
    attempt(value).map_err(|fault| {
        let path = spelled(&fault.path);
        let joint = if path.is_empty() || path.starts_with('[') {
            ""
        } else {
            "."
        };
        E::custom(format!("{key}{joint}{path}: {}", fault.message))
    })
}

/// Splits the path `nested` puts before a message from the message:
/// `.source.x: why` is `[source, x]` and `why`.
fn split_path(message: &str) -> (Vec<String>, &str) {
    let mut path = Vec::new();
    let mut rest = message;
    loop {
        let (key, after) = if let Some(named) = rest.strip_prefix('.') {
            let is_end = |c: char| !c.is_ascii_alphanumeric() && c != '_';
            named.split_at(named.find(is_end).unwrap_or(named.len()))
        } else if rest.starts_with('[') {
            rest.split_at(rest.find(']').map_or(rest.len(), |end| end + 1))
        } else {
            break;
        };
        if key.is_empty() {
            return (Vec::new(), message);
        }
        path.push(key.to_string());
        rest = after;
    }
    match rest.strip_prefix(": ") {
        Some(why) if !path.is_empty() => (path, why),
        _ => (Vec::new(), message),
    }
}

/// serde's words for a value of another type, in the format's: what must be
/// there, and the type of what was. The value itself is left out.
fn retold(message: &str) -> String {
    let split = |rest: &'static str| message.strip_prefix(rest)?.rsplit_once(", expected ");
    let Some((found, expected)) = split("invalid type: ") else {
        return message.to_string();
    };
    let types = [
        ("null", "null"),
        ("unit value", "null"),
        ("boolean", "a boolean"),
        ("integer", "a number"),
        ("floating point", "a number"),
        ("string", "a string"),
        ("character", "a string"),
        ("sequence", "an array"),
        ("map", "an object"),
    ];
    match types.iter().find(|(word, _)| found.starts_with(word)) {
        Some((_, was)) => format!("must be {expected} (was {was})"),
        None => message.to_string(),
    }
}

/// Reads `value` as a `T`. serde stops at the first problem, so each key the
/// shape does not take is named, taken out and the value read again, until
/// it reads, a problem of another kind is met or 32 keys are named.
///
/// # Errors
///
/// For a value that is not a `T`, with the problems found.
pub fn read<T: DeserializeOwned>(value: &Value) -> Result<T, Issues> {
    let mut value = Cow::Borrowed(value);
    let mut issues = Vec::new();
    loop {
        let fault = match attempt(&value) {
            Ok(read) if issues.is_empty() => return Ok(read),
            Ok(_) => return Err(Issues(issues)),
            Err(fault) => fault,
        };
        if issues.len() == MAX_ISSUES {
            issues.push(Issue::invalid("", "and more"));
            return Err(Issues(issues));
        }
        issues.push(fault.issue());
        let Some(key) = fault.unknown else {
            return Err(Issues(issues));
        };
        if let Some(Value::Object(map)) = at_mut(value.to_mut(), &fault.path) {
            map.shift_remove(&key);
        }
    }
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

fn at_mut<'a>(value: &'a mut Value, path: &[String]) -> Option<&'a mut Value> {
    path.iter().try_fold(value, |at, key| match at {
        Value::Object(map) => map.get_mut(key),
        Value::Array(items) => items.get_mut(index(key)?),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::json;

    use super::super::shapes::{MediaSource, Turn};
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
            let issues = read::<Outer>(&value).err().map(|issues| issues.to_string());
            assert_eq!(issues.as_deref(), expected);
        }
    }

    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    #[allow(dead_code, reason = "only read")]
    struct Holder {
        source: MediaSource,
    }

    #[test]
    fn finds_the_key_whatever_it_is_called() {
        let source = |extra: &str| {
            let mut source = json!({ "kind": "url", "mediaType": "a/b", "url": "u" });
            source[extra] = json!(1);
            json!({ "source": source })
        };
        let mut twice = source("source");
        twice["x"] = json!({ "x": 1 });
        for (value, expected) in [
            (source("a`b"), "source.a`b must be removed"),
            (source("source"), "source.source must be removed"),
            (twice, "source.source must be removed; x must be removed"),
        ] {
            assert_eq!(read::<Holder>(&value).unwrap_err().to_string(), expected);
        }
    }

    #[test]
    fn a_text_cannot_pass_for_serdes_words() {
        let value = json!({ "role": "user", "content": "a, expected b" });
        let issues = read::<Turn>(&value).unwrap_err().to_string();
        assert_eq!(issues, "content: must be a sequence (was a string)");
    }

    #[test]
    fn names_the_place_in_a_tagged_value() {
        let at = "1970-01-01T00:00:00Z";
        let turn = |block: Value| json!({ "role": "user", "content": [block], "at": at });
        let source = json!({ "kind": "url", "mediaType": "a/b", "url": "u", "x": 1, "y": 2 });
        let image = json!({ "type": "image", "source": source });
        let unknown = |path: &str| format!("{path}.x must be removed; {path}.y must be removed");
        let citation = json!({
            "type": "citation", "citedText": "", "source": { "documentRef": { "index": "1" } },
        });
        for (block, expected) in [
            (image.clone(), unknown("content[0].source")),
            (
                json!({ "type": "tool_result", "callId": "c", "content": [image] }),
                unknown("content[0].content[0].source"),
            ),
            (
                json!({ "type": "tool_result", "callId": "c", "content": [{ "type": "text" }] }),
                "content[0].content[0].text is required".into(),
            ),
            (
                json!({ "type": "text", "text": 1 }),
                "content[0]: must be a string (was a number)".into(),
            ),
            (
                citation,
                "content[0].source.documentRef.index: must be f64 (was a string)".into(),
            ),
        ] {
            let issues = read::<Turn>(&turn(block)).unwrap_err();
            assert_eq!(issues.to_string(), expected);
        }
    }

    #[test]
    fn stops_after_a_bounded_number_of_unknown_keys() {
        let mut value = json!({ "inner": { "name": "a", "count": 1 } });
        for i in 0..20_000 {
            value[format!("x{i:05}")] = json!(1);
        }
        let issues = read::<Outer>(&value).unwrap_err();
        let lines = issues.lines();
        assert_eq!(lines.len(), MAX_ISSUES + 1);
        assert_eq!(lines[0], "x00000 must be removed");
        assert_eq!(lines[MAX_ISSUES], "and more");
        let first = issues.iter().next().unwrap();
        assert_eq!(
            (first.path(), first.kind()),
            ("x00000", &IssueKind::Unknown)
        );
    }
}
