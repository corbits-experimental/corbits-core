//! A path is checked against the shape a module declares for the value it
//! reads: an op's input and output, a receive's input, a map's list, a
//! race's `{ winner, output }`. A value no shape declares is not checked.

use serde_json::{json, Value};

use super::WorkflowDocument;
use super::{split_path, Bound, Flow, Problem, Segment, Selector, Step, StepKind};
use crate::modules::ModuleOp;

/// Why no value of the shape has the path, or why one may not.
#[derive(Clone, Default)]
struct Lack {
    never: Option<String>,
    maybe: Option<String>,
}

fn never(why: String) -> Lack {
    let never = Some(why);
    Lack { never, maybe: None }
}

fn op_of<'b>(name: &'b str, bound: &'b Bound) -> Option<&'b ModuleOp> {
    let op = bound.part(name)?;
    op.module.spec().ops().get(op.name)
}

fn output_of(step: &Step, bound: &Bound) -> Option<Value> {
    match &step.kind {
        StepKind::Call(op) => Some(op_of(op, bound)?.output.written()),
        StepKind::Receive { input, .. } => {
            let input = bound.part(input)?;
            Some(input.module.spec().inputs().get(input.name)?.written())
        }
        StepKind::Map { step, tolerate, .. } => {
            let item = output_of(step, bound).unwrap_or_else(|| json!({}));
            // A tolerated failure reads null in the list.
            let items = if tolerate.unwrap_or_default() > 0 {
                json!({ "anyOf": [item, { "type": "null" }] })
            } else {
                item
            };
            Some(json!({ "type": "array", "items": items }))
        }
        StepKind::Race(racers) => {
            let names: Vec<&String> = racers.iter().map(|(name, _)| name).collect();
            let properties = json!({ "winner": { "enum": names }, "output": {} });
            let required = ["winner", "output"];
            Some(json!({ "type": "object", "properties": properties, "required": required }))
        }
        _ => None,
    }
}

fn described(schema: &Value) -> String {
    match schema["type"].as_str() {
        Some("array") => "a list".into(),
        Some("null") => "null".into(),
        Some("object") => match schema["properties"].as_object() {
            Some(fields) if !fields.is_empty() => {
                let keys: Vec<&str> = fields.keys().map(String::as_str).collect();
                format!("an object of {}", keys.join(", "))
            }
            _ => "an object".into(),
        },
        Some("integer") => "an integer".into(),
        Some(of) => format!("a {of}"),
        None => "a fixed value".into(),
    }
}

fn walk(schema: &Value, segments: &[Segment], at: &str) -> Lack {
    let Some((segment, rest)) = segments.split_first() else {
        return Lack::default();
    };
    if let Some(members) = schema["anyOf"].as_array() {
        return union(members, segments, at);
    }
    match (schema["type"].as_str(), segment) {
        (Some("array"), Segment::Index(index)) => {
            let any = json!({});
            walk(
                schema.get("items").unwrap_or(&any),
                rest,
                &format!("{at}[{index}]"),
            )
        }
        (Some("array"), Segment::Key(key)) => never(format!(
            "{at} is a list, so it has no {key}; read an item with [n]"
        )),
        (Some("object"), Segment::Index(_)) => never(format!("{at} is an object, not a list")),
        (Some("object"), Segment::Key(key)) => {
            let here = format!("{at}.{key}");
            let Some(field) = schema["properties"].get(key) else {
                let others = &schema["additionalProperties"];
                if others.is_object() {
                    return walk(others, rest, &here);
                }
                return never(format!(
                    "{at} declares no {key}; it is {}",
                    described(schema)
                ));
            };
            let mut lack = walk(field, rest, &here);
            let required = schema["required"].as_array();
            let must = required.is_some_and(|all| all.iter().any(|one| one.as_str() == Some(key)));
            if !must && lack.never.is_none() {
                lack.maybe
                    .get_or_insert(format!("{here} is optional and may be absent"));
            }
            lack
        }
        // A shape that says nothing here.
        (None, _) if schema.get("const").is_none() && schema.get("enum").is_none() => {
            Lack::default()
        }
        _ => never(format!(
            "{at} is {}, so it has no {segment}",
            described(schema)
        )),
    }
}

/// No value has the path when no member does; one may lack it when some
/// member does.
fn union(members: &[Value], segments: &[Segment], at: &str) -> Lack {
    let lacks: Vec<Lack> = members
        .iter()
        .map(|member| walk(member, segments, at))
        .collect();
    let Some(first) = lacks.iter().position(|lack| lack.never.is_some()) else {
        let maybe = lacks.into_iter().find(|lack| lack.maybe.is_some());
        return maybe.unwrap_or_default();
    };
    if lacks.iter().all(|lack| lack.never.is_some()) {
        return lacks[first].clone();
    }
    let member = &members[first];
    let at_top = walk(member, &segments[..1], at).never.is_some();
    let why = if at_top {
        format!(
            "{at} may be {}, which has no {}",
            described(member),
            segments[0]
        )
    } else {
        lacks[first].never.clone().unwrap_or_default()
    };
    Lack {
        never: None,
        maybe: Some(why),
    }
}

/// What a path into a step reads: the step, its `input` or `output`, that
/// field as the path has it, and the way within it.
struct OfStep<'f> {
    step: &'f Step,
    field: String,
    at: String,
    within: Vec<Segment>,
}

fn into_step<'f>(path: &str, flow: &'f Flow) -> Option<OfStep<'f>> {
    let mut segments = split_path(path)?.into_iter();
    let (Some(Segment::Key(root)), Some(Segment::Key(id)), Some(Segment::Key(field))) =
        (segments.next(), segments.next(), segments.next())
    else {
        return None;
    };
    let step = flow.step(&id).filter(|_| root == "steps")?;
    Some(OfStep {
        step,
        at: format!("steps.{id}.{field}"),
        field,
        within: segments.collect(),
    })
}

fn lack_of(path: &str, flow: &Flow, bound: &Bound) -> Option<Lack> {
    let read = into_step(path, flow)?;
    let schema = match (&*read.field, &read.step.kind) {
        ("output", _) => output_of(read.step, bound)?,
        ("input", StepKind::Call(op)) => op_of(op, bound)?.input.written(),
        _ => return None,
    };
    Some(walk(&schema, &read.within, &read.at))
}

/// Every path no value of its shape has, or, outside `firstOf`, that a value
/// may lack.
pub(super) fn check(flow: &Flow, bound: &Bound) -> Vec<Problem> {
    let steps = flow.steps.iter().flat_map(|(id, step)| {
        let at = format!("/steps/{id}");
        let of = format!("step {id}");
        let selectors = step.selectors_at(&at).into_iter();
        selectors.map(move |(at, selector)| (of.clone(), at, selector))
    });
    let output = flow.output.iter();
    let output = output.map(|one| ("its output".to_owned(), "/output".to_owned(), one));
    let read = |(of, at, selector): (String, String, &Selector)| {
        let paths = selector.paths_at(&at).into_iter();
        let problem = paths.filter_map(|read| {
            let path = read.path;
            let lack = lack_of(path, flow, bound)?;
            let why = match (lack.never, lack.maybe) {
                (Some(never), _) => format!("{path} cannot resolve: {never}"),
                (None, Some(maybe)) if read.required => format!(
                    "{path} may not resolve: {maybe}; read it inside firstOf, with what to read instead"
                ),
                _ => return None,
            };
            Some(Problem::new("shape", read.at, format!("{of}: {why}")))
        });
        problem.collect::<Vec<_>>()
    };
    steps.chain(output).flat_map(read).collect()
}

/// The shape `step` wants its input in, and what that is of.
fn wants(step: &Step, bound: &Bound) -> Option<(Value, String)> {
    match &step.kind {
        StepKind::Tool(name) => {
            let schema = Value::Object(bound.tool(name)?.input_schema.clone());
            Some((schema, format!("tool {name}")))
        }
        StepKind::Compute(name) => {
            let schema = bound.function(name)?.takes.first()?.clone();
            Some((schema, format!("function {name}")))
        }
        StepKind::Call(name) => {
            let schema = op_of(name, bound)?.input.written();
            Some((schema, format!("op {name}")))
        }
        _ => None,
    }
}

/// Whether `value` is of no type the schema takes; only what is plain in it
/// is looked at.
fn misfits(schema: &Value, value: &Value) -> bool {
    if let Some(members) = schema["anyOf"].as_array() {
        return members.iter().all(|member| misfits(member, value));
    }
    if let Some(values) = schema["enum"].as_array() {
        return !values.contains(value);
    }
    match schema["type"].as_str() {
        Some("string") => !value.is_string(),
        Some("boolean") => !value.is_boolean(),
        Some("null") => !value.is_null(),
        Some("array") => !value.is_array(),
        Some("object") => !value.is_object(),
        Some("number") => !value.is_number(),
        Some("integer") => value.as_f64().is_none_or(|n| n.fract() != 0.0),
        _ => false,
    }
}

/// Where what a step hands over as it is written cannot be what is wanted.
fn handed(schema: &Value, selector: &Selector, at: &str, to: &str, notes: &mut Vec<Problem>) {
    let other = match selector {
        Selector::Literal(value) if misfits(schema, value) => value.to_string(),
        Selector::List(_) if misfits(schema, &json!([])) => "a list".into(),
        Selector::Object(_) if misfits(schema, &json!({})) => "an object".into(),
        Selector::Object(fields) => return fields_handed(schema, fields, at, to, notes),
        _ => return,
    };
    let wanted = described(schema);
    let why = format!("{to} takes {wanted} here, not {other}");
    notes.push(Problem::new("input-shape", at, why));
}

fn fields_handed(
    schema: &Value,
    fields: &[(String, Selector)],
    at: &str,
    to: &str,
    notes: &mut Vec<Problem>,
) {
    let Some(known) = schema["properties"].as_object() else {
        return;
    };
    let mut note = |at: &str, why: String| notes.push(Problem::new("input-shape", at, why));
    let required = schema["required"].as_array().into_iter().flatten();
    for key in required.filter_map(Value::as_str) {
        if !fields.iter().any(|(field, _)| field == key) {
            note(at, format!("{to} needs {key}, which its input has not"));
        }
    }
    for (key, inner) in fields {
        let at = format!("{at}/object/{}", key.replace('~', "~0").replace('/', "~1"));
        if let Some(schema) = known.get(key) {
            handed(schema, inner, &at, to, notes);
        } else if !schema["additionalProperties"].is_object() {
            let known: Vec<&str> = known.keys().map(String::as_str).collect();
            let hint = super::hint(key, known.iter().copied());
            let known = known.join(", ");
            let why = format!("{to} takes no {key}; it takes {known}{hint}");
            notes.push(Problem::new("input-shape", at, why));
        }
    }
}

/// What the types of this program's own tools and functions say of a
/// document that every SDK takes.
pub(super) fn notes(document: &WorkflowDocument, bound: &Bound) -> Vec<Problem> {
    let flow = document.flow();
    let mut notes = Vec::new();
    for (id, step) in &flow.steps {
        let at = format!("/steps/{id}");
        if let (Some((schema, of)), Some(input)) = (wants(step, bound), &step.input) {
            // A tool is sent what is no object as `{ input }`.
            let plain = !matches!(
                input,
                Selector::Object(_) | Selector::From(_) | Selector::Merge(_)
            );
            let wrapped = matches!(step.kind, StepKind::Tool(_)) && plain;
            if !wrapped {
                handed(
                    &schema,
                    input,
                    &format!("{at}/input"),
                    &format!("step {id}: {of}"),
                    &mut notes,
                );
            }
        }
        for (at, selector) in step.selectors_at(&at) {
            notes.extend(unread(selector, &at, &format!("step {id}"), flow, bound));
        }
    }
    if let Some(output) = &flow.output {
        notes.extend(unread(output, "/output", "its output", flow, bound));
    }
    notes
}

/// The paths into a function's answer that it never has.
fn unread(selector: &Selector, at: &str, of: &str, flow: &Flow, bound: &Bound) -> Vec<Problem> {
    let paths = selector.paths_at(at).into_iter();
    let note = paths.filter_map(|read| {
        let of_step = into_step(read.path, flow).filter(|one| one.field == "output")?;
        let StepKind::Compute(name) = &of_step.step.kind else {
            return None;
        };
        let schema = bound.function(name)?.answers.as_ref()?;
        let why = walk(schema, &of_step.within, &of_step.at).never?;
        let why = format!("{of}: {} cannot resolve: {why}", read.path);
        Some(Problem::new("shape", read.at, why))
    });
    note.collect()
}
