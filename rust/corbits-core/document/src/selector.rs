//! What a step reads, as data.

use serde_json::Value;

use crate::problem::part;

/// What a step's `input` or `when`, or a workflow's `output`, reads.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Selector {
    /// A path: `input...` or `steps.<id>.output...`.
    From(String),
    /// This value.
    Literal(Value),
    /// An object of what each selector reads, by key in the hash's order.
    Object(Vec<(String, Selector)>),
    /// A list of what each selector reads.
    List(Vec<Selector>),
    /// The first that has a value: a step that did not run has none.
    FirstOf(Vec<Selector>),
    /// Whether two values are the same JSON.
    Equals(Box<[Selector; 2]>),
    /// The objects spread in order, a later key winning.
    Merge(Vec<Selector>),
}

/// One part of a path.
#[derive(Clone, Debug, PartialEq)]
#[doc(hidden)]
#[allow(clippy::exhaustive_enums, reason = "for the engine alone")]
pub enum Segment {
    Key(String),
    Index(usize),
}

impl std::fmt::Display for Segment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Segment::Key(key) => f.write_str(key),
            Segment::Index(index) => write!(f, "{index}"),
        }
    }
}

/// `a.b[0].c`: keys by dots, each with any number of `[n]` after it.
#[doc(hidden)]
pub fn split_path(path: &str) -> Option<Vec<Segment>> {
    let mut segments = Vec::new();
    for part in path.split('.') {
        let (key, indices) = part.split_at(part.find('[').unwrap_or(part.len()));
        if key.is_empty() || key.contains(']') {
            return None;
        }
        segments.push(Segment::Key(key.into()));
        let mut rest = indices;
        while !rest.is_empty() {
            let (index, after) = rest.strip_prefix('[')?.split_once(']')?;
            if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            segments.push(Segment::Index(index.parse().unwrap_or(usize::MAX)));
            rest = after;
        }
    }
    Some(segments)
}

/// The step a path reads and the field of it, if it reads a step.
#[doc(hidden)]
pub fn step_field(path: &str) -> Option<(String, String)> {
    let mut segments = split_path(path)?.into_iter();
    if segments.next()? != Segment::Key("steps".into()) {
        return None;
    }
    let text = |segment: Option<Segment>| segment.map(|s| s.to_string()).unwrap_or_default();
    Some((text(segments.next()), text(segments.next())))
}

impl Selector {
    /// The selectors inside it.
    pub fn nested(&self) -> Vec<&Selector> {
        self.parts().into_iter().map(|(_, one)| one).collect()
    }

    /// Each selector inside it, with where it is in it.
    fn parts(&self) -> Vec<(String, &Selector)> {
        let list = |key: &str, all: &'_ [Selector]| -> Vec<String> {
            (0..all.len()).map(|n| format!("/{key}/{n}")).collect()
        };
        let (at, all): (Vec<String>, &[Selector]) = match self {
            Selector::From(_) | Selector::Literal(_) => return Vec::new(),
            Selector::Object(fields) => {
                let part = |(key, one)| (format!("/object/{}", part(key)), one);
                return fields.iter().map(|(key, one)| part((key, one))).collect();
            }
            Selector::List(all) => (list("list", all), all),
            Selector::FirstOf(all) => (list("firstOf", all), all),
            Selector::Merge(all) => (list("merge", all), all),
            Selector::Equals(both) => (list("equals", &both[..]), &both[..]),
        };
        at.into_iter().zip(all).collect()
    }

    /// Every path it reads.
    pub fn paths(&self) -> Vec<&str> {
        self.paths_at("")
            .into_iter()
            .map(|read| read.path)
            .collect()
    }

    /// Every path it reads, with where it is written and whether it must
    /// resolve, which it need not inside `firstOf`.
    #[doc(hidden)]
    pub fn paths_at(&self, at: &str) -> Vec<Read<'_>> {
        if let Selector::From(path) = self {
            return vec![Read {
                path,
                at: format!("{at}/from"),
                required: true,
            }];
        }
        let either = matches!(self, Selector::FirstOf(_));
        let parts = self.parts().into_iter();
        let mut all: Vec<Read<'_>> = parts
            .flat_map(|(part, one)| one.paths_at(&format!("{at}{part}")))
            .collect();
        for read in &mut all {
            read.required &= !either;
        }
        all
    }

    /// The paths it reads outside any `firstOf`: those that must resolve.
    #[doc(hidden)]
    pub fn required(&self) -> Vec<&str> {
        let all = self.paths_at("").into_iter();
        all.filter(|read| read.required)
            .map(|read| read.path)
            .collect()
    }

    /// The paths it reads that have no value, `has` saying which fields of
    /// which steps have one.
    #[doc(hidden)]
    pub fn lacking(&self, has: &dyn Fn(&str, &str) -> bool) -> Vec<&str> {
        if let Selector::From(path) = self {
            return match step_field(path) {
                Some((id, field)) if !has(&id, &field) => vec![path],
                _ => Vec::new(),
            };
        }
        let parts: Vec<_> = self.nested().iter().map(|one| one.lacking(has)).collect();
        if matches!(self, Selector::FirstOf(_)) && parts.iter().any(Vec::is_empty) {
            return Vec::new();
        }
        parts.concat()
    }

    /// The path and the literal an `equals` compares, if it does.
    pub(crate) fn comparison(&self) -> Option<(&str, &Value)> {
        let Selector::Equals(both) = self else {
            return None;
        };
        match &**both {
            [Selector::Literal(value), Selector::From(path)]
            | [Selector::From(path), Selector::Literal(value)] => Some((path, value)),
            _ => None,
        }
    }

    /// Each comparison of a path with a literal in it, with where it is.
    pub(crate) fn comparisons(&self, at: &str) -> Vec<(String, &str, &Value)> {
        let inner = self.parts().into_iter();
        let inner = inner.flat_map(|(part, one)| one.comparisons(&format!("{at}{part}")));
        let own = self.comparison();
        let own = own.map(|(path, value)| (at.to_owned(), path, value));
        inner.chain(own).collect()
    }

    pub(crate) fn from_json(json: &Value, at: &str) -> Result<Self, (String, String)> {
        const FORMS: &str = "a selector is one of { \"from\": path }, { \"literal\": value }, { \"object\": { key: selector } }, { \"list\": [selector] }, { \"firstOf\": [selector] }, { \"equals\": [a, b] }, { \"merge\": [selector] }";
        let no = || (at.to_owned(), format!("{json} reads nothing; {FORMS}"));
        let fields = json.as_object().ok_or_else(no)?;
        let (Some((key, value)), 1) = (fields.iter().next(), fields.len()) else {
            return Err(no());
        };
        let all = |value: &Value| -> Result<Vec<Self>, (String, String)> {
            let items = value.as_array().ok_or_else(no)?.iter().enumerate();
            let read = |(n, one)| Self::from_json(one, &format!("{at}/{key}/{n}"));
            items.map(read).collect()
        };
        Ok(match (key.as_str(), value) {
            ("from", Value::String(path)) => Selector::From(path.clone()),
            ("literal", value) => Selector::Literal(value.clone()),
            ("object", Value::Object(held)) => {
                let read = |(key, one): (&String, &Value)| {
                    let one = Self::from_json(one, &format!("{at}/object/{}", part(key)))?;
                    Ok::<_, (String, String)>((key.clone(), one))
                };
                let mut fields = held.iter().map(read).collect::<Result<Vec<_>, _>>()?;
                fields.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
                Selector::Object(fields)
            }
            ("list", items) => Selector::List(all(items)?),
            ("firstOf", any) => {
                let any = all(any)?;
                if any.is_empty() {
                    return Err(no());
                }
                Selector::FirstOf(any)
            }
            ("merge", each) => Selector::Merge(all(each)?),
            ("equals", both) => {
                let both: [Selector; 2] = all(both)?.try_into().map_err(|_| no())?;
                Selector::Equals(Box::new(both))
            }
            _ => return Err(no()),
        })
    }
}

/// A path a selector reads.
#[doc(hidden)]
#[derive(Debug)]
#[allow(clippy::exhaustive_structs, reason = "for the engine alone")]
pub struct Read<'a> {
    pub path: &'a str,
    pub at: String,
    pub required: bool,
}
