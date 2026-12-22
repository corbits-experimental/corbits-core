//! Modules (§3.8): a name, a version and the shapes of its kinds, with a
//! state folded beside the kernel's, and a run read with the modules held.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::blobs::spill::{absent_values, AbsentValue};
use crate::event::kind::{classify, Class, KindOf};
use crate::event::shapes::ModuleRef;
use crate::event::{Event, Failure, FORMAT};
use crate::json::to_json;
use crate::state::views::ModuleState;
use crate::state::{reduce, RunState};

/// The type of one field of a module's shape.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    String,
    Number,
}

impl Field {
    fn name(self) -> &'static str {
        match self {
            Field::String => "string",
            Field::Number => "number",
        }
    }

    fn takes(self, value: &Value) -> bool {
        match self {
            Field::String => value.is_string(),
            Field::Number => value.is_number(),
        }
    }
}

/// An object whose fields are all required, read from its JSON Schema.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(from = "ObjectSchema")]
pub struct Shape(BTreeMap<String, Field>);

/// The JSON Schema of such an object, as far as a shape needs it.
#[derive(Deserialize)]
struct ObjectSchema {
    properties: BTreeMap<String, Property>,
}

#[derive(Deserialize)]
struct Property {
    r#type: Field,
}

impl From<ObjectSchema> for Shape {
    fn from(schema: ObjectSchema) -> Self {
        let field = |(name, property): (String, Property)| (name, property.r#type);
        Self(schema.properties.into_iter().map(field).collect())
    }
}

impl Shape {
    /// Its JSON Schema.
    pub fn schema(&self) -> Value {
        let property =
            |(name, field): (&String, &Field)| (name.clone(), json!({ "type": field.name() }));
        json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "properties": self.0.iter().map(property).collect::<Map<_, _>>(),
            "required": self.0.keys().collect::<Vec<_>>(),
        })
    }

    pub fn issues(&self, value: &Value) -> Vec<String> {
        let wrong = |(name, field): (&String, &Field)| match value.get(name) {
            Some(held) if field.takes(held) => None,
            Some(held) => Some(format!("{name} must be a {} (was {held})", field.name())),
            None => Some(format!("{name} must be a {} (was missing)", field.name())),
        };
        self.0.iter().filter_map(wrong).collect()
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ModuleOp {
    pub input: Shape,
    pub output: Shape,
    /// Whether recovery may call it again.
    pub idempotent: bool,
}

/// What a module declares.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModuleSpec {
    pub name: String,
    pub version: u64,
    /// Earlier versions whose events it reads too.
    pub reads: Vec<u64>,
    pub events: BTreeMap<String, Shape>,
    pub ops: BTreeMap<String, ModuleOp>,
    pub inputs: BTreeMap<String, Shape>,
}

impl ModuleSpec {
    pub fn reads_version(&self, version: u64) -> bool {
        version == self.version || self.reads.contains(&version)
    }

    /// The module as a reader in any language takes it.
    pub fn schema(&self) -> Value {
        let each = |shapes: &BTreeMap<String, Shape>| -> Map<String, Value> {
            let schema = |(name, shape): (&String, &Shape)| (name.clone(), shape.schema());
            shapes.iter().map(schema).collect()
        };
        let op = |(name, op): (&String, &ModuleOp)| {
            let schemas = json!({ "input": op.input.schema(), "output": op.output.schema() });
            (name.clone(), schemas)
        };
        let mut schema = json!({
            "name": self.name,
            "version": self.version,
            "events": each(&self.events),
            "ops": self.ops.iter().map(op).collect::<Map<_, _>>(),
            "inputs": each(&self.inputs),
        });
        if !self.reads.is_empty() {
            schema["reads"] = json!(self.reads);
        }
        schema
    }
}

/// A module's event as its reducer sees it: its class, its name without the
/// module's, the version the run declares and the event's `data`.
#[derive(Clone, Copy, Debug)]
pub struct ModuleEvent<'a> {
    pub class: Class,
    pub name: &'a str,
    pub version: u64,
    pub data: &'a Value,
}

/// A module as a reader holds it. Its code may fail, as any code may.
pub trait Module: Send + Sync {
    fn spec(&self) -> &ModuleSpec;
    fn init(&self) -> Result<Value, String>;
    fn reduce(&self, state: Value, event: ModuleEvent, kernel: &RunState) -> Result<Value, String>;
}

/// A run's log read with some modules.
#[derive(Clone, Debug)]
pub struct RunRead {
    pub state: RunState,
    /// Every module a director of the run declared that none held reads.
    pub unknown: Vec<ModuleRef>,
    pub absent: Vec<AbsentValue>,
}

impl RunState {
    /// A module's state: its first one until the run holds any of it.
    pub fn module(&self, module: &dyn Module) -> Result<Value, String> {
        match self.modules.get(&module.spec().name) {
            Some(held) => Ok(held.state.clone()),
            None => module.init(),
        }
    }
}

/// Why a log could not be read.
#[derive(Clone, Debug, PartialEq)]
pub enum Unread {
    Refused(Failure),
    /// A module's own code failed.
    Threw(String),
}

/// Every kind is the kernel's or of a module the run declares by then;
/// answers the modules it declared.
fn declared(events: &[Value]) -> Result<Vec<ModuleRef>, Failure> {
    let mut current: Vec<ModuleRef> = Vec::new();
    let mut all: Vec<ModuleRef> = Vec::new();
    for event in events {
        let seq = &event["seq"];
        if event["v"] != json!(FORMAT) {
            let v = &event["v"];
            let message = format!("seq {seq}: format {v}, and this reader reads up to {FORMAT}");
            return Err(Failure::new("unsupported-format", message));
        }
        let kind = event["kind"].as_str().unwrap_or_default();
        if kind == "director.resolved" {
            let modules = event["data"].get("modules").cloned().unwrap_or(json!([]));
            current = serde_json::from_value(modules).unwrap_or_default();
            for module in &current {
                if !all.contains(module) {
                    all.push(module.clone());
                }
            }
        }
        let known = match classify(kind) {
            KindOf::Kernel(_) => true,
            KindOf::Module { module, .. } => current.iter().any(|held| *held.name == *module),
            KindOf::Unknown => false,
        };
        if !known {
            return Err(Failure::new(
                "unknown-kind",
                format!(
                "seq {seq}: {kind} is neither a kernel kind nor a kind of a module the run declares"
            ),
            ));
        }
    }
    Ok(all)
}

/// `readRun`: a log folded with the modules a reader holds.
pub fn read_run(log: &[Value], modules: &[&dyn Module]) -> Result<RunRead, Unread> {
    let mut unknown = declared(log).map_err(Unread::Refused)?;
    unknown.retain(|module| {
        let reads = |held: &&dyn Module| {
            held.spec().name == *module.name && held.spec().reads_version(module.version)
        };
        !modules.iter().any(reads)
    });
    let mut state = RunState::default();
    for value in log {
        let event = crate::event::parse_event(value.clone())
            .map_err(|error| Unread::Threw(error.to_string()))?;
        reduce_with(&mut state, modules, &event).map_err(Unread::Threw)?;
    }
    Ok(RunRead {
        state,
        unknown,
        absent: absent_values(log),
    })
}

/// Folds an event into the kernel's views and the state of the module it is
/// of, whose code may fail.
pub fn reduce_with(
    state: &mut RunState,
    modules: &[&dyn Module],
    event: &Event,
) -> Result<(), String> {
    reduce(state, event);
    let held = |name: &str| modules.iter().find(|held| held.spec().name == name);
    let kind = event.payload.kind();
    if kind == "director.resolved" {
        for declared in state.status.modules.iter().flatten() {
            let Some(module) = held(&declared.name) else {
                continue;
            };
            let kept = state.modules.get(&*declared.name);
            if module.spec().reads_version(declared.version)
                || kept.is_some_and(|kept| kept.unread.is_some())
            {
                continue;
            }
            let unread = ModuleState {
                state: module.init()?,
                unread: Some(declared.version),
                absent: false,
            };
            state.modules.insert(declared.name.to_string(), unread);
        }
        return Ok(());
    }
    let KindOf::Module {
        class,
        module,
        name,
    } = classify(&kind)
    else {
        return Ok(());
    };
    let mut declared = state.status.modules.iter().flatten();
    let declared = declared.find(|declared| *declared.name == *module);
    let (Some(held), Some(version)) = (held(module), declared.map(|declared| declared.version))
    else {
        return Ok(());
    };
    let current = match state.modules.get(module) {
        Some(kept) if kept.unread.is_some() || kept.absent => return Ok(()),
        Some(kept) => kept.state.clone(),
        None => held.init()?,
    };
    let value = to_json(event);
    let absent = !absent_values(std::slice::from_ref(&value)).is_empty();
    let next = if absent {
        held.init()?
    } else {
        let view = ModuleEvent {
            class,
            name,
            version,
            data: &value["data"],
        };
        held.reduce(current, view, state)?
    };
    let next = ModuleState {
        state: next,
        unread: None,
        absent,
    };
    state.modules.insert(module.to_string(), next);
    Ok(())
}
