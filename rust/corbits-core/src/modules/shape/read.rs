//! A shape read back from the JSON Schema it is written as.

use serde_json::{json, Map, Value};

use super::{ObjectShape, Shape, DIALECT};
use crate::in_words::debug_in_words;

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

pub(super) fn read(schema: &Value, at: &str) -> Result<Shape, UnreadSchema> {
    Shape::try_from(schema).map_err(|error| error.under(at))
}
