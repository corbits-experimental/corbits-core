//! The shape of a module's value: what it takes, as a check and as the JSON
//! Schema a reader in any language checks it with.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Map, Value};

use crate::in_words::debug_in_words;
use crate::json::jcs;

const DIALECT: &str = "https://json-schema.org/draft/2020-12/schema";

/// The most bytes of a value, a key or a check's words that an issue
/// quotes: issues are written into the log, which has no room for a whole
/// value.
const MOST_QUOTED: usize = 128;

/// The most issues told of one value.
const MOST_ISSUES: usize = 32;

type Check = dyn Fn(&Value) -> Result<(), String> + Send + Sync;

/// What a value of a module may be. Cloning one is cheap.
///
/// ```
/// use corbits_core::modules::Shape;
/// use serde_json::json;
///
/// let charge = Shape::object()
///     .required("amount", Shape::integer())
///     .required("currency", Shape::one_of(["eur", "usd"]))
///     .optional("tags", Shape::list(Shape::string()))
///     .shape();
///
/// assert!(charge.issues(&json!({ "amount": 5, "currency": "eur" })).is_empty());
/// assert_eq!(
///     charge.issues(&json!({ "amount": "5", "currency": "eur", "tags": [1] })),
///     [r#"amount must be an integer (was "5")"#, "tags[0] must be a string (was 1)"],
/// );
/// ```
///
/// A shape is also read from the JSON Schema of one, by `TryFrom<&Value>` or
/// serde. A schema that says what no constructor here can is refused, never
/// read as less than it says.
#[derive(Clone)]
pub struct Shape(Arc<Kind>);

enum Kind {
    Any,
    Null,
    Boolean,
    Number,
    Integer,
    String,
    OneOf(Vec<Value>),
    List(Shape),
    Object(ObjectShape),
    AnyOf(Vec<Shape>),
    Checked { schema: Value, check: Box<Check> },
    Described { shape: Shape, text: String },
}

/// An object's fields, each named as it is added: see [`Shape::object`].
#[derive(Clone, Default)]
pub struct ObjectShape {
    fields: BTreeMap<String, Field>,
    others: Others,
}

#[derive(Clone)]
struct Field {
    shape: Shape,
    required: bool,
}

/// What becomes of a key that is no field.
#[derive(Clone, Default)]
enum Others {
    #[default]
    Taken,
    Refused,
    Of(Shape),
}

impl ObjectShape {
    /// With a field every value holds.
    pub fn required(self, name: impl Into<String>, shape: impl Into<Shape>) -> Self {
        self.field(name, shape, true)
    }

    /// With a field a value may leave out.
    pub fn optional(self, name: impl Into<String>, shape: impl Into<Shape>) -> Self {
        self.field(name, shape, false)
    }

    fn field(mut self, name: impl Into<String>, shape: impl Into<Shape>, required: bool) -> Self {
        let shape = shape.into();
        self.fields.insert(name.into(), Field { shape, required });
        self
    }

    /// Refusing every key that is no field; without it they are taken.
    pub fn closed(self) -> Self {
        Self {
            others: Others::Refused,
            ..self
        }
    }

    /// With every key that is no field holding a value of `shape`.
    pub fn others(self, shape: impl Into<Shape>) -> Self {
        Self {
            others: Others::Of(shape.into()),
            ..self
        }
    }

    /// The shape of an object with these fields. Wherever a shape is asked
    /// for, the object itself does as well.
    pub fn shape(self) -> Shape {
        Shape::of(Kind::Object(self))
    }

    /// The fields that hold one value alone, which tell the object from
    /// others.
    fn tags(&self) -> impl Iterator<Item = (&String, &Value)> {
        let required = self.fields.iter().filter(|(_, field)| field.required);
        required.filter_map(|(name, field)| match &*field.shape.plain().0 {
            Kind::OneOf(values) if values.len() == 1 => Some((name, &values[0])),
            _ => None,
        })
    }

    fn schema(&self) -> Value {
        let mut schema = json!({ "type": "object" });
        if !self.fields.is_empty() {
            let property = |(name, field): (&String, &Field)| (name.clone(), field.shape.written());
            schema["properties"] = self.fields.iter().map(property).collect();
        }
        let required = self.fields.iter().filter(|(_, field)| field.required);
        let required: Vec<&String> = required.map(|(name, _)| name).collect();
        if !required.is_empty() {
            schema["required"] = json!(required);
        }
        match &self.others {
            Others::Taken => {}
            Others::Refused => schema["additionalProperties"] = json!(false),
            Others::Of(shape) => schema["additionalProperties"] = shape.written(),
        }
        schema
    }

    fn judge(&self, value: &Value, path: &str, issues: &mut Issues) {
        let Some(held) = value.as_object() else {
            return wrong(path, "must be an object", Some(value), issues);
        };
        for (name, field) in &self.fields {
            match held.get(name) {
                Some(value) => field.shape.judge(value, &under(path, name), issues),
                None if field.required => {
                    let expected = format!("must be {}", field.shape.expected());
                    wrong(&under(path, name), &expected, None, issues);
                }
                None => {}
            }
        }
        if matches!(self.others, Others::Taken) {
            return;
        }
        for (name, value) in held {
            if issues.told.len() >= MOST_ISSUES {
                return;
            }
            if self.fields.contains_key(name) {
                continue;
            }
            match &self.others {
                Others::Of(shape) => shape.judge(value, &under(path, name), issues),
                _ => issues
                    .told
                    .push(format!("{} must be removed", under(path, name))),
            }
        }
    }
}

impl From<ObjectShape> for Shape {
    fn from(object: ObjectShape) -> Self {
        object.shape()
    }
}

impl Shape {
    fn of(kind: Kind) -> Self {
        Self(Arc::new(kind))
    }

    /// Any JSON value.
    pub fn any() -> Self {
        Self::of(Kind::Any)
    }

    /// `null` alone.
    pub fn null() -> Self {
        Self::of(Kind::Null)
    }

    /// `true` or `false`.
    pub fn boolean() -> Self {
        Self::of(Kind::Boolean)
    }

    /// Any number, whole or not.
    pub fn number() -> Self {
        Self::of(Kind::Number)
    }

    /// A number without a fraction, `1.0` among them.
    pub fn integer() -> Self {
        Self::of(Kind::Integer)
    }

    /// Any string, the empty one among them.
    pub fn string() -> Self {
        Self::of(Kind::String)
    }

    /// Exactly one of `values`.
    pub fn one_of<V: Into<Value>>(values: impl IntoIterator<Item = V>) -> Self {
        Self::of(Kind::OneOf(values.into_iter().map(Into::into).collect()))
    }

    /// An array of any length, each item of `items`.
    pub fn list(items: impl Into<Shape>) -> Self {
        Self::of(Kind::List(items.into()))
    }

    /// An object, whose fields are added to it.
    pub fn object() -> ObjectShape {
        ObjectShape::default()
    }

    /// A value of at least one of `shapes`.
    pub fn any_of<S: Into<Shape>>(shapes: impl IntoIterator<Item = S>) -> Self {
        Self::of(Kind::AnyOf(shapes.into_iter().map(Into::into).collect()))
    }

    /// What the other constructors cannot say: the JSON Schema other readers
    /// check with, and a check that takes the same values. `check` answers
    /// what the value must be, such as `must be at least 1`; where the value
    /// is and what it was are added.
    ///
    /// ```
    /// use corbits_core::modules::Shape;
    /// use serde_json::json;
    ///
    /// let count = Shape::checked(json!({ "type": "integer", "minimum": 1 }), |value| {
    ///     let fits = value.as_u64().is_some_and(|count| count >= 1);
    ///     fits.then_some(()).ok_or_else(|| "must be an integer of at least 1".into())
    /// });
    /// assert_eq!(count.issues(&json!(0)), ["must be an integer of at least 1 (was 0)"]);
    /// ```
    pub fn checked(
        schema: Value,
        check: impl Fn(&Value) -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        let check = Box::new(check);
        Self::of(Kind::Checked { schema, check })
    }

    /// The shape with words for whoever fills one in, a model among them:
    /// its schema's `description`. It takes the same values.
    pub fn described(&self, text: impl Into<String>) -> Self {
        let (shape, text) = (self.clone(), text.into());
        Self::of(Kind::Described { shape, text })
    }

    /// The shape without words for whoever fills one in.
    fn plain(&self) -> &Self {
        match &*self.0 {
            Kind::Described { shape, .. } => shape.plain(),
            _ => self,
        }
    }

    /// The shape with one more field, that says `name` alone. None when it
    /// is no object, or has the field.
    pub(crate) fn tagged(&self, tag: &str, name: &str) -> Option<Self> {
        let with = |object: ObjectShape| {
            let is_free = !object.fields.contains_key(tag);
            is_free.then(|| object.required(tag, Self::one_of([name])).shape())
        };
        match &*self.0 {
            Kind::Any => with(Self::object()),
            Kind::Object(object) => with(object.clone()),
            Kind::AnyOf(shapes) => {
                let shapes = shapes.iter().map(|shape| shape.tagged(tag, name));
                Some(Self::any_of(shapes.collect::<Option<Vec<_>>>()?))
            }
            Kind::Described { shape, text } => Some(shape.tagged(tag, name)?.described(text)),
            _ => None,
        }
    }

    /// Its JSON Schema.
    pub fn schema(&self) -> Value {
        let mut schema = self.written();
        if let Value::Object(schema) = &mut schema {
            let dialect = schema.entry("$schema");
            dialect.or_insert_with(|| DIALECT.into());
        }
        schema
    }

    /// The schema without the dialect, which only the outermost names.
    pub(crate) fn written(&self) -> Value {
        match &*self.0 {
            Kind::Any => json!({}),
            Kind::Null => json!({ "type": "null" }),
            Kind::Boolean => json!({ "type": "boolean" }),
            Kind::Number => json!({ "type": "number" }),
            Kind::Integer => json!({ "type": "integer" }),
            Kind::String => json!({ "type": "string" }),
            Kind::OneOf(values) => json!({ "enum": values }),
            Kind::List(items) => match &*items.0 {
                Kind::Any => json!({ "type": "array" }),
                _ => json!({ "type": "array", "items": items.written() }),
            },
            Kind::Object(object) => object.schema(),
            Kind::AnyOf(shapes) => {
                json!({ "anyOf": shapes.iter().map(Shape::written).collect::<Vec<_>>() })
            }
            Kind::Checked { schema, .. } => schema.clone(),
            Kind::Described { shape, text } => {
                let mut schema = shape.written();
                schema["description"] = json!(text);
                schema
            }
        }
    }

    /// Why `value` is not of the shape: a sentence per problem, each naming
    /// the path it is at, and none for a value that fits. What was there is
    /// quoted, a long value cut, and only the first problems of many told,
    /// so the issues of any value fit an event.
    pub fn issues(&self, value: &Value) -> Vec<String> {
        self.told(value, true)
    }

    /// As [`issues`](Self::issues), each saying what kind of value was there
    /// and not which.
    pub(crate) fn issues_by_kind(&self, value: &Value) -> Vec<String> {
        self.told(value, false)
    }

    fn told(&self, value: &Value, quotes: bool) -> Vec<String> {
        let told = Vec::new();
        let mut issues = Issues { told, quotes };
        self.judge(value, "", &mut issues);
        issues.told
    }

    fn judge(&self, value: &Value, path: &str, issues: &mut Issues) {
        if issues.told.len() >= MOST_ISSUES {
            return;
        }
        let fits = match &*self.0 {
            Kind::Any => true,
            Kind::Null => value.is_null(),
            Kind::Boolean => value.is_boolean(),
            Kind::Number => value.is_number(),
            Kind::Integer => is_integer(value),
            Kind::String => value.is_string(),
            Kind::OneOf(values) => values.iter().any(|one| same(one, value)),
            Kind::AnyOf(shapes) => {
                shapes.iter().any(|shape| shape.issues(value).is_empty())
                    || meant(shapes, value, path, issues)
            }
            Kind::Described { shape, .. } => return shape.judge(value, path, issues),
            Kind::Object(object) => return object.judge(value, path, issues),
            Kind::List(shape) => {
                let Some(items) = value.as_array() else {
                    return wrong(path, "must be an array", Some(value), issues);
                };
                for (i, item) in items.iter().enumerate() {
                    if issues.told.len() >= MOST_ISSUES {
                        return;
                    }
                    shape.judge(item, &format!("{path}[{i}]"), issues);
                }
                return;
            }
            Kind::Checked { check, .. } => {
                if let Err(problem) = check(value) {
                    wrong(path, &problem, Some(value), issues);
                }
                return;
            }
        };
        if !fits {
            let expected = format!("must be {}", self.expected());
            wrong(path, &expected, Some(value), issues);
        }
    }

    /// The shape in the words of an issue.
    fn expected(&self) -> String {
        match &*self.0 {
            Kind::Any => "given".into(),
            Kind::Null => "null".into(),
            Kind::Boolean => "a boolean".into(),
            Kind::Number => "a number".into(),
            Kind::Integer => "an integer".into(),
            Kind::String => "a string".into(),
            Kind::OneOf(values) => either(values.iter().map(ToString::to_string)),
            Kind::List(_) => "an array".into(),
            Kind::Object(_) => "an object".into(),
            Kind::AnyOf(shapes) => either(shapes.iter().map(Shape::expected)),
            Kind::Checked { .. } => "of its shape".into(),
            Kind::Described { shape, .. } => shape.expected(),
        }
    }
}

/// Tells the problems of the one of `shapes` that `value` is meant as, or of
/// the tag that says which, and whether it told any. `an object or an object`
/// would help nobody.
fn meant(shapes: &[Shape], value: &Value, path: &str, issues: &mut Issues) -> bool {
    let Some(held) = value.as_object() else {
        return false;
    };
    let objects = shapes.iter().filter_map(|shape| match &*shape.plain().0 {
        Kind::Object(object) => Some(object),
        _ => None,
    });
    let objects: Vec<&ObjectShape> = objects.collect();
    let is_meant = |object: &&&ObjectShape| {
        let mut tags = object.tags().peekable();
        if tags.peek().is_some() {
            return tags.all(|(tag, name)| held.get(tag).is_some_and(|held| same(held, name)));
        }
        // Named by its one key.
        let mut names = object.fields.keys();
        matches!(object.others, Others::Refused)
            && object.fields.len() == 1
            && names.all(|name| held.contains_key(name))
    };
    let mut fit = objects.iter().filter(is_meant);
    if let (Some(object), None) = (fit.next(), fit.next()) {
        object.judge(value, path, issues);
        return true;
    }
    let [first, rest @ ..] = &objects[..] else {
        return false;
    };
    let is_shared = |tag: &String| {
        let has = |object: &&ObjectShape| object.tags().any(|(name, _)| name == tag);
        rest.iter().all(has) && !rest.is_empty()
    };
    let Some((tag, _)) = first.tags().find(|(tag, _)| is_shared(tag)) else {
        return false;
    };
    let names = objects.iter().flat_map(|object| object.tags());
    let mut names: Vec<String> = names
        .filter(|(name, _)| *name == tag)
        .map(|(_, value)| value.to_string())
        .collect();
    names.dedup();
    if held
        .get(tag)
        .is_some_and(|held| names.contains(&held.to_string()))
    {
        return false;
    }
    let expected = format!("must be {}", either(names.into_iter()));
    wrong(&under(path, tag), &expected, held.get(tag), issues);
    true
}

fn either(choices: impl Iterator<Item = String>) -> String {
    choices.collect::<Vec<_>>().join(" or ")
}

fn is_integer(value: &Value) -> bool {
    value.is_i64() || value.is_u64() || value.as_f64().is_some_and(|number| number.fract() == 0.0)
}

/// Whether two values are one to a reader of JSON, to whom `1` is `1.0`.
fn same(one: &Value, other: &Value) -> bool {
    one == other
        || (std::mem::discriminant(one) == std::mem::discriminant(other)
            && !one.is_string()
            && jcs(one) == jcs(other))
}

fn under(path: &str, key: &str) -> String {
    let key = quoted(key);
    if path.is_empty() {
        key
    } else {
        format!("{path}.{key}")
    }
}

/// What is wrong with a value.
struct Issues {
    told: Vec<String>,
    /// Each quotes what was there.
    quotes: bool,
}

fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

fn wrong(path: &str, expected: &str, held: Option<&Value>, issues: &mut Issues) {
    if issues.told.len() >= MOST_ISSUES {
        return;
    }
    let was = match held {
        None => "missing".into(),
        Some(value) if issues.quotes => quoted(&value.to_string()),
        Some(value) => kind_of(value).into(),
    };
    let joint = if path.is_empty() { "" } else { " " };
    issues
        .told
        .push(format!("{path}{joint}{} (was {was})", quoted(expected)));
}

/// `text` as it is, or the start of one too long to quote.
fn quoted(text: &str) -> String {
    if text.len() <= MOST_QUOTED {
        return text.into();
    }
    let mut end = MOST_QUOTED;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}... ({} bytes, cut)", &text[..end], text.len())
}

/// A JSON Schema that no [`Shape`] constructor makes: read as a shape it
/// would take other values than it says.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}{problem}", if at.is_empty() { String::new() } else { format!("{at}: ") })]
pub struct UnreadSchema {
    at: String,
    problem: String,
}

debug_in_words!(UnreadSchema);

impl UnreadSchema {
    fn new(problem: impl Into<String>) -> Self {
        Self {
            at: String::new(),
            problem: problem.into(),
        }
    }

    fn under(self, key: &str) -> Self {
        let at = if self.at.is_empty() {
            key.into()
        } else {
            format!("{key}.{}", self.at)
        };
        Self { at, ..self }
    }
}

impl TryFrom<&Value> for Shape {
    type Error = UnreadSchema;

    fn try_from(schema: &Value) -> Result<Self, UnreadSchema> {
        let mut keywords = match schema {
            Value::Bool(true) => return Ok(Self::any()),
            Value::Object(keywords) => keywords.clone(),
            _ => return Err(UnreadSchema::new("a schema is an object or true")),
        };
        if let Some(dialect) = keywords.shift_remove("$schema") {
            if dialect != DIALECT {
                return Err(UnreadSchema::new(format!("$schema is not {DIALECT}")));
            }
        }
        let description = match keywords.shift_remove("description") {
            Some(Value::String(text)) => Some(text),
            Some(_) => return Err(UnreadSchema::new("description must be a string")),
            None => None,
        };
        let shape = match keywords.shift_remove("type") {
            Some(Value::String(of)) => typed(&of, &mut keywords)?,
            Some(_) => return Err(UnreadSchema::new("type must be one type's name")),
            None => untyped(&mut keywords)?,
        };
        match keywords.keys().next() {
            Some(keyword) => Err(UnreadSchema::new(format!("no shape says {keyword}"))),
            None => Ok(match description {
                Some(text) => shape.described(text),
                None => shape,
            }),
        }
    }
}

/// The shape of a schema that names its type, whose keywords it takes.
fn typed(of: &str, keywords: &mut Map<String, Value>) -> Result<Shape, UnreadSchema> {
    Ok(match of {
        "null" => Shape::null(),
        "boolean" => Shape::boolean(),
        "number" => Shape::number(),
        "integer" => Shape::integer(),
        "string" => Shape::string(),
        "array" => match keywords.shift_remove("items") {
            Some(items) => Shape::list(read(&items, "items")?),
            None => Shape::list(Shape::any()),
        },
        "object" => object(keywords)?.shape(),
        other => return Err(UnreadSchema::new(format!("no type is named {other}"))),
    })
}

fn untyped(keywords: &mut Map<String, Value>) -> Result<Shape, UnreadSchema> {
    if let Some(value) = keywords.shift_remove("const") {
        return Ok(Shape::one_of([value]));
    }
    let list = |keyword: &str, of: Value| match of {
        Value::Array(items) => Ok(items),
        _ => Err(UnreadSchema::new(format!("{keyword} must be a list"))),
    };
    if let Some(values) = keywords.shift_remove("enum") {
        return Ok(Shape::one_of(list("enum", values)?));
    }
    if let Some(shapes) = keywords.shift_remove("anyOf") {
        let shapes = list("anyOf", shapes)?;
        let shapes = shapes.iter().map(|shape| read(shape, "anyOf"));
        return Ok(Shape::any_of(shapes.collect::<Result<Vec<_>, _>>()?));
    }
    Ok(Shape::any())
}

fn object(keywords: &mut Map<String, Value>) -> Result<ObjectShape, UnreadSchema> {
    let properties = match keywords.shift_remove("properties") {
        None => Map::new(),
        Some(Value::Object(properties)) => properties,
        Some(_) => return Err(UnreadSchema::new("properties must be an object")),
    };
    let required = keywords
        .shift_remove("required")
        .unwrap_or_else(|| json!([]));
    let required: Vec<String> = serde_json::from_value(required)
        .map_err(|_| UnreadSchema::new("required must be a list of names"))?;
    if let Some(name) = (required.iter()).find(|name| !properties.contains_key(*name)) {
        let problem = format!("required names {name}, which is no property");
        return Err(UnreadSchema::new(problem));
    }
    let mut object = Shape::object();
    for (name, schema) in &properties {
        let shape = read(schema, name)?;
        object = object.field(name, shape, required.contains(name));
    }
    Ok(match keywords.shift_remove("additionalProperties") {
        None | Some(Value::Bool(true)) => object,
        Some(Value::Bool(false)) => object.closed(),
        Some(schema) => object.others(read(&schema, "additionalProperties")?),
    })
}

fn read(schema: &Value, at: &str) -> Result<Shape, UnreadSchema> {
    Shape::try_from(schema).map_err(|error| error.under(at))
}

impl<'de> Deserialize<'de> for Shape {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let schema = Value::deserialize(deserializer)?;
        Shape::try_from(&schema).map_err(serde::de::Error::custom)
    }
}

impl Serialize for Shape {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.schema().serialize(serializer)
    }
}

impl fmt::Debug for Shape {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Shape({})", self.written())
    }
}

impl fmt::Debug for ObjectShape {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ObjectShape({})", self.schema())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order() -> Shape {
        Shape::object()
            .required("id", Shape::string())
            .optional("paid", Shape::boolean())
            .optional("state", Shape::one_of(["open", "sent"]))
            .optional("note", Shape::any_of([Shape::string(), Shape::null()]))
            .required(
                "lines",
                Shape::list(Shape::object().required("count", Shape::integer()).closed()),
            )
            .others(Shape::number())
            .shape()
    }

    #[test]
    fn tells_every_problem_by_its_path() {
        let fits = json!({ "id": "o", "lines": [{ "count": 1.0 }], "note": null, "weight": 0.5 });
        assert_eq!(order().issues(&fits), [""; 0]);
        let wrong = json!({
            "paid": 1, "state": "lost", "note": 2, "x": "y",
            "lines": [{ "count": 1.5 }, { "count": 1, "sku": "a" }, []],
        });
        assert_eq!(
            order().issues(&wrong),
            [
                "id must be a string (was missing)",
                "lines[0].count must be an integer (was 1.5)",
                "lines[1].sku must be removed",
                "lines[2] must be an object (was [])",
                "note must be a string or null (was 2)",
                "paid must be a boolean (was 1)",
                r#"state must be "open" or "sent" (was "lost")"#,
                r#"x must be a number (was "y")"#,
            ]
        );
    }

    #[test]
    fn an_object_is_nothing_else() {
        let empty = Shape::object().shape();
        assert!(empty.issues(&json!({ "any": 1 })).is_empty());
        for other in [json!(null), json!(5), json!([])] {
            let issue = format!("must be an object (was {other})");
            assert_eq!(empty.issues(&other), [issue]);
        }
    }

    #[test]
    fn no_value_makes_an_issue_longer_than_its_start() {
        let long = "é\\".repeat(100_000);
        let text = Shape::object().required("text", Shape::string()).shape();
        let issues = text.issues(&json!({ "text": [long] }));
        assert!(issues[0].starts_with(r#"text must be a string (was ["é\\"#));
        assert!(issues[0].len() < 256, "{}", issues[0]);
        let closed = Shape::object().closed().shape();
        assert!(closed.issues(&json!({ long.clone(): 1 }))[0].len() < 256);
        let echoes = Shape::checked(json!({}), |value| Err(value.to_string()));
        assert!(echoes.issues(&json!(long))[0].len() < 512);
        let many = Shape::list(Shape::null()).issues(&json!(vec![1; 10_000]));
        assert_eq!(many.len(), MOST_ISSUES);
        let wide = (0..100).fold(Shape::object(), |object, i| {
            object.required(format!("f{i}"), Shape::null())
        });
        assert_eq!(wide.shape().issues(&json!({})).len(), MOST_ISSUES);
    }

    #[test]
    fn reads_back_the_schema_it_writes() {
        let schema = order().schema();
        assert_eq!(schema["$schema"], DIALECT);
        assert_eq!(schema["required"], json!(["id", "lines"]));
        assert_eq!(Shape::try_from(&schema).unwrap().schema(), schema);
        let optional = json!({ "type": "object", "properties": { "a": { "type": "string" } } });
        let optional = Shape::try_from(&optional).unwrap();
        assert!(optional.issues(&json!({})).is_empty());
    }

    #[test]
    fn refuses_a_schema_it_would_read_as_less() {
        let property = |schema: Value| json!({ "type": "object", "properties": { "n": schema } });
        let cases = [
            (
                property(json!({ "type": "number", "minimum": 1 })),
                "n: no shape says minimum",
            ),
            (
                json!({ "type": "array", "properties": {} }),
                "no shape says properties",
            ),
            (
                json!({ "type": "object", "required": ["a"] }),
                "required names a, which is no property",
            ),
            (
                json!({ "type": ["string", "null"] }),
                "type must be one type's name",
            ),
            (json!(false), "a schema is an object or true"),
        ];
        for (schema, why) in cases {
            assert_eq!(Shape::try_from(&schema).unwrap_err().to_string(), why);
        }
    }
}
