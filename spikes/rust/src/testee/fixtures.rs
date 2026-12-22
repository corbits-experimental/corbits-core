//! What rows name instead of spelling out: the modules of
//! `conformance/modules/registry.json`, and the integrity scheme rule
//! `fixture.scheme` gives.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::event::kind::Class;
use crate::fnv::fnv1a64;
use crate::integrity::{chain_content, Report, Scheme};
use crate::json::jcs;
use crate::modules::{Module, ModuleEvent, ModuleOp, ModuleSpec, Shape};
use crate::state::RunState;

use super::conformance_dir;

/// How a fixture's state is made of its events.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    /// A list per event, input and op, of what each carried.
    #[serde(rename = "default")]
    Lists,
    /// The version each event was written under.
    Versions,
    /// Code that must not run.
    Traps,
}

struct Fixture {
    spec: ModuleSpec,
    state: State,
}

impl Module for Fixture {
    fn spec(&self) -> &ModuleSpec {
        &self.spec
    }

    fn init(&self) -> Result<Value, String> {
        let ModuleSpec {
            events,
            inputs,
            ops,
            ..
        } = &self.spec;
        match self.state {
            State::Traps => Err("module code ran".into()),
            State::Versions => Ok(json!([])),
            State::Lists => {
                let names = events.keys().chain(inputs.keys()).chain(ops.keys());
                Ok(names.map(|name| (name.clone(), json!([]))).collect())
            }
        }
    }

    fn reduce(&self, mut state: Value, event: ModuleEvent, _: &RunState) -> Result<Value, String> {
        let (list, item) = match self.state {
            State::Traps => return Err("module code ran".into()),
            State::Versions => (&mut state, json!(event.version)),
            State::Lists => {
                let carried = match event.class {
                    Class::Intent => return Ok(state),
                    Class::Outcome => "result",
                    Class::Decision | Class::Input => "data",
                };
                (&mut state[event.name], event.data[carried].clone())
            }
        };
        list.as_array_mut()
            .ok_or_else(|| format!("the module has no {}", event.name))?
            .push(item);
        Ok(state)
    }
}

/// `modules/registry.json` as written: shapes as JSON Schema, and each state
/// by name, since a reducer is code.
#[derive(Deserialize)]
struct Written {
    name: String,
    version: u64,
    #[serde(default)]
    reads: Vec<u64>,
    events: BTreeMap<String, Shape>,
    ops: BTreeMap<String, ModuleOp>,
    inputs: BTreeMap<String, Shape>,
    state: State,
}

impl From<Written> for Fixture {
    fn from(written: Written) -> Self {
        let Written {
            name,
            version,
            reads,
            events,
            ops,
            inputs,
            state,
        } = written;
        let spec = ModuleSpec {
            name,
            version,
            reads,
            events,
            ops,
            inputs,
        };
        Self { spec, state }
    }
}

/// The module rows name `name`.
pub fn module(name: &str) -> Result<Box<dyn Module>, String> {
    let path = conformance_dir().join("modules/registry.json");
    let text =
        std::fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut all: BTreeMap<String, Written> =
        serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
    let written = all
        .remove(name)
        .ok_or_else(|| format!("no module {name}"))?;
    Ok(Box::new(Fixture::from(written)))
}

pub fn scoped(modules: &[Box<dyn Module>]) -> Vec<&dyn Module> {
    modules.iter().map(AsRef::as_ref).collect()
}

/// A scheme that links events by a hash anyone can compute and signs none.
pub struct StubScheme;

const TAG: &str = "fnv1a64";

fn genesis() -> String {
    format!("{TAG}-{}", "0".repeat(16))
}

fn link(event: &Value) -> String {
    format!("{TAG}-{}", fnv1a64(&jcs(&chain_content(event))))
}

impl Scheme for StubScheme {
    fn id(&self) -> &'static str {
        TAG
    }

    fn seal(&self, head: Option<&Value>, events: Vec<Value>) -> Result<Vec<Value>, String> {
        let mut prev = head.map_or_else(genesis, link);
        let chain = |mut event: Value| {
            if let Value::Object(fields) = &mut event {
                fields.remove("proof");
                fields.insert("prev".into(), json!(prev));
            }
            prev = link(&event);
            event
        };
        Ok(events.into_iter().map(chain).collect())
    }

    fn verify(&self, head: Option<&Value>, events: &[Value]) -> Report {
        let mut expected = head.map_or_else(genesis, link);
        for (index, event) in events.iter().enumerate() {
            let reason = if event["prev"] != json!(expected) {
                "its prev is not the link of the event before it"
            } else if event.get("proof").is_some() {
                "it carries a proof this scheme cannot check"
            } else {
                expected = link(event);
                continue;
            };
            return Report::Broken {
                index,
                reason: reason.into(),
            };
        }
        Report::Whole {
            signers: vec![None; events.len()],
        }
    }
}

/// The scheme rows name `id`.
pub fn scheme(id: &str) -> Result<&'static dyn Scheme, String> {
    match id {
        TAG => Ok(&StubScheme),
        _ => Err(format!("no scheme {id}")),
    }
}
