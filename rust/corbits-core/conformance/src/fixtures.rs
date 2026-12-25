//! What rows name instead of spelling out: the modules of
//! `conformance/modules/registry.json`, and the integrity scheme rule
//! `fixture.scheme` gives.

use std::collections::BTreeMap;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Value};

use corbits_core::event::text::NonEmpty;
use corbits_core::event::NewEvent;
use corbits_core::fnv::fnv1a64;
use corbits_core::integrity::{chain_content, Report, Scheme};
use corbits_core::json::jcs;
use corbits_core::modules::{
    InvalidModule, Module, ModuleError, ModuleEvent, ModuleOp, ModuleSpec, Shape,
};
use corbits_core::ports::{PortCall, PortError};
use corbits_core::state::RunState;

use crate::corpus::conformance_dir;
use crate::json::to_json;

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

    fn init(&self) -> Result<Value, ModuleError> {
        match self.state {
            State::Traps => Err("module code ran".into()),
            State::Versions => Ok(json!([])),
            State::Lists => {
                let (events, inputs) = (self.spec.events().keys(), self.spec.inputs().keys());
                let names = events.chain(inputs).chain(self.spec.ops().keys());
                Ok(names.map(|name| (name.clone(), json!([]))).collect())
            }
        }
    }

    fn reduce(
        &self,
        mut state: Value,
        event: ModuleEvent,
        _: &RunState,
    ) -> Result<Value, ModuleError> {
        let (list, item) = match self.state {
            State::Traps => return Err("module code ran".into()),
            State::Versions => (&mut state, json!(event.version())),
            State::Lists => {
                let carried = match event {
                    ModuleEvent::Outcome { result, .. } => json!(result),
                    ModuleEvent::Decision { data, .. } | ModuleEvent::Input { data, .. } => {
                        data.clone()
                    }
                    _ => return Ok(state),
                };
                (&mut state[event.name()], carried)
            }
        };
        list.as_array_mut()
            .ok_or_else(|| format!("the module has no {}", event.name()))?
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

impl TryFrom<Written> for Fixture {
    type Error = InvalidModule;

    fn try_from(written: Written) -> Result<Self, InvalidModule> {
        let Written {
            name,
            version,
            reads,
            events,
            ops,
            inputs,
            state,
        } = written;
        let mut spec = ModuleSpec::builder(name).version(version).reads(reads);
        for (name, shape) in events {
            spec = spec.event(name, shape);
        }
        for (name, op) in ops {
            spec = spec.op(name, op);
        }
        for (name, shape) in inputs {
            spec = spec.input(name, shape);
        }
        Ok(Self {
            spec: spec.build()?,
            state,
        })
    }
}

/// The module rows name `name`.
pub fn module(name: &str) -> Result<Box<dyn Module>, String> {
    let fixture = Fixture::try_from(written(name)?).map_err(|error| error.to_string())?;
    Ok(Box::new(fixture))
}

fn written(name: &str) -> Result<Written, String> {
    let path = conformance_dir().join("modules/registry.json");
    let text =
        std::fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut all: BTreeMap<String, Written> =
        serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
    all.remove(name).ok_or_else(|| format!("no module {name}"))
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

#[async_trait]
impl Scheme for StubScheme {
    fn id(&self) -> &'static str {
        TAG
    }

    async fn seal(
        &self,
        head: Option<&NewEvent>,
        mut events: Vec<NewEvent>,
    ) -> PortCall<Vec<NewEvent>> {
        let mut prev = head.map_or_else(genesis, |head| link(&to_json(head)));
        for event in &mut events {
            let linked = NonEmpty::new(prev);
            event.prev = Some(linked.map_err(|error| PortError::new(error.to_string()))?);
            event.proof = None;
            prev = link(&to_json(event));
        }
        Ok(events)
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
