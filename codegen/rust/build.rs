// Generates the protocol's types with typify from the published schema into
// OUT_DIR/protocol.rs. Each `number` is read into `JsNumber` (src/number.rs),
// the one type written by hand: a JSON number as JavaScript holds it, which
// writes `3` where an `f64` writes `3.0`, and which holds the schema's
// `minimum` and `maximum`, since typify checks neither.

use std::collections::BTreeSet;
use std::path::PathBuf;

use schemars::schema::{RootSchema, SchemaObject};
use typify::{TypeSpace, TypeSpaceImpl, TypeSpaceSettings};

const SCHEMA: &str = "../../packages/protocol/schema/protocol.schema.json";

// The type a schema of a number is read into. A bound is a whole number.
fn bounded(number: &serde_json::Value) -> String {
    let bound = |key: &str, none: i64| {
        number.get(key).map_or(none, |bound| {
            bound
                .as_i64()
                .unwrap_or_else(|| panic!("{key} {bound} of a number"))
        })
    };
    let (least, most) = (bound("minimum", i64::MIN), bound("maximum", i64::MAX));
    format!("crate::number::JsNumber<{{ {least} }}, {{ {most} }}>")
}

// Every distinct schema of a number, each a conversion typify matches whole.
fn numbers(node: &serde_json::Value, found: &mut BTreeSet<String>) {
    match node {
        serde_json::Value::Object(map) => {
            if map.get("type").and_then(|t| t.as_str()) == Some("number") {
                found.insert(node.to_string());
            }
            map.values().for_each(|v| numbers(v, found));
        }
        serde_json::Value::Array(items) => items.iter().for_each(|v| numbers(v, found)),
        _ => {}
    }
}

fn main() {
    println!("cargo:rerun-if-changed={SCHEMA}");
    let text = std::fs::read_to_string(SCHEMA).expect("the published schema");
    let schema: serde_json::Value = serde_json::from_str(&text).unwrap();
    let mut found = BTreeSet::new();
    numbers(&schema, &mut found);
    let mut settings = TypeSpaceSettings::default();
    settings.map_typespace_settings(|s| s.with_struct_builder(false));
    for number in &found {
        let schema: SchemaObject = serde_json::from_str(number).unwrap();
        settings.with_conversion(
            schema,
            bounded(&serde_json::from_str(number).unwrap()),
            [TypeSpaceImpl::Default].into_iter(),
        );
    }
    let root: RootSchema = serde_json::from_value(schema).unwrap();
    let mut types = TypeSpace::new(&settings);
    types
        .add_root_schema(root)
        .expect("typify takes the schema");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("protocol.rs");
    std::fs::write(out, types.to_stream().unwrap().to_string()).unwrap();
}
