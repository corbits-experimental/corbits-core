//! What a document's selectors read of a run: resolved again on every
//! decide.

use serde_json::{Map, Value};

use super::{split_path, Segment, Selector};
use crate::event::shapes::Ref;
use crate::json::{jcs, stringify};
use crate::refs::json_ref;

/// What a path read: `None` for a field that is there and holds nothing.
pub(super) type Resolved = Result<Option<Value>, String>;

/// What selectors read of a run: `{ input, steps }`, a step's fields only
/// those it has.
pub(super) struct Context {
    pub input: Option<Value>,
    pub steps: Map<String, Value>,
}

impl Context {
    fn path(&self, path: &str) -> Resolved {
        let segments = split_path(path).ok_or_else(|| format!("invalid path {path}"))?;
        let no = |segment: &Segment| format!("no {segment} in {path}");
        let (root, rest) = segments.split_first().ok_or("an empty path")?;
        let (mut cursor, rest) = match root {
            Segment::Key(key) if key == "input" => match (&self.input, rest.first()) {
                (Some(input), _) => (input, rest),
                (None, None) => return Ok(None),
                (None, Some(segment)) => return Err(no(segment)),
            },
            Segment::Key(key) if key == "steps" => match rest.split_first() {
                None => return Ok(Some(Value::Object(self.steps.clone()))),
                Some((id, rest)) => {
                    let step = self.steps.get(&id.to_string());
                    (step.ok_or_else(|| no(id))?, rest)
                }
            },
            other => return Err(no(other)),
        };
        for segment in rest {
            let found = match segment {
                Segment::Key(key) => cursor.as_object().and_then(|held| held.get(key)),
                Segment::Index(index) => cursor.as_array().and_then(|held| held.get(*index)),
            };
            cursor = found.ok_or_else(|| no(segment))?;
        }
        Ok(Some(cursor.clone()))
    }

    pub(super) fn read(&self, selector: &Selector) -> Resolved {
        let each = |all: &[Selector]| -> Result<Vec<Option<Value>>, String> {
            all.iter().map(|one| self.read(one)).collect()
        };
        Ok(Some(match selector {
            Selector::Literal(value) => value.clone(),
            Selector::From(path) => return self.path(path),
            Selector::List(items) => {
                let items = each(items)?.into_iter();
                Value::Array(items.map(Option::unwrap_or_default).collect())
            }
            Selector::FirstOf(any) => {
                let mut read = any.iter().filter_map(|one| self.read(one).ok().flatten());
                (read.next()).ok_or("firstOf: none of its operands has a value")?
            }
            Selector::Equals(both) => {
                let [a, b] = &**both;
                match (self.read(a)?, self.read(b)?) {
                    (Some(a), Some(b)) => (a == b || jcs(&a) == jcs(&b)).into(),
                    (a, b) => (a.is_none() && b.is_none()).into(),
                }
            }
            Selector::Merge(all) => {
                let mut merged = Map::new();
                for (i, value) in each(all)?.into_iter().enumerate() {
                    let value = value.unwrap_or_default();
                    let Value::Object(fields) = value else {
                        let what = described(&value);
                        let n = i + 1;
                        return Err(format!("merge: operand {n} is {what}, not an object"));
                    };
                    merged.extend(fields);
                }
                merged.into()
            }
            Selector::Object(fields) => {
                let mut read = Map::new();
                for (key, one) in fields {
                    if let Some(value) = self.read(one)? {
                        read.insert(key.clone(), value);
                    }
                }
                read.into()
            }
            _ => return Err("a selector of a later release".into()),
        }))
    }
}

impl Context {
    /// The ref to what a selector that resolves reads.
    pub(super) fn written(&self, selector: &Selector) -> Ref {
        let text = self.text(selector).unwrap_or_else(|| "null".into());
        Ref {
            reference: format!("json:{text}"),
        }
    }

    /// The JSON text of what a selector reads. An `object`'s keys are written
    /// in the order it holds them, `"10"` before `"9"`, where a value read is
    /// written as JavaScript holds it.
    fn text(&self, selector: &Selector) -> Option<String> {
        Some(match selector {
            Selector::Object(fields) => {
                let field = |(key, one): &(String, Selector)| {
                    let key = stringify(&key.as_str().into());
                    Some(format!("{key}:{}", self.text(one)?))
                };
                let fields: Vec<String> = fields.iter().filter_map(field).collect();
                format!("{{{}}}", fields.join(","))
            }
            Selector::List(items) => {
                let item = |one| self.text(one).unwrap_or_else(|| "null".into());
                let items: Vec<String> = items.iter().map(item).collect();
                format!("[{}]", items.join(","))
            }
            Selector::FirstOf(any) => {
                let mut any = any.iter();
                let first = any.find(|one| matches!(self.read(one), Ok(Some(_))))?;
                return self.text(first);
            }
            other => {
                let value = self.read(other).ok()??;
                json_ref(&value).reference["json:".len()..].to_owned()
            }
        })
    }
}

fn described(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Array(_) => "a list",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Object(_) => "an object",
    }
}
