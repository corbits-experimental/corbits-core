//! The durable functions of `durable/**/*.jsonl`: a run of a row's program,
//! driven as an executor drives it, and a reader's look at a log.

mod program;

use std::collections::BTreeSet;
use std::sync::Arc;

use corbits_core::director::{Cause, Command, Director, DirectorError};
use corbits_core::event::classed::InputEvent;
use corbits_core::event::{Event, Id, IsoTime};
use corbits_core::modules::Module;
use corbits_core::testing::TestRun;
use corbits_core::workflow::{Flow, Reading};
use corbits_core::{RunState, Workflow};
use serde_json::{json, Value};

use super::workflow::Log;
use crate::fixtures;
use crate::subject::{text, Shown, Subject};
use program::Program;

pub(super) const SUBJECTS: &[(&str, Subject)] = &[
    ("durable.run", run),
    ("durable.read", read),
    ("durable.step-name", step_name),
    ("durable.feed", feed),
];

const REF: &str = "durable-row";

/// What code has beside its function: the modules it declares and the
/// directors it may start.
struct Brings {
    modules: Vec<Arc<dyn Module>>,
    children: BTreeSet<String>,
}

impl Brings {
    /// A workflow here always holds a list of directors. Where the row's code
    /// holds none it is given `all` that anything in the row starts, for the
    /// node to judge.
    fn by(code: &Value, all: &BTreeSet<String>) -> Result<Self, String> {
        let names = |of: &Value| -> Option<Vec<String>> {
            let names = of.as_array()?.iter().filter_map(Value::as_str);
            Some(names.map(Into::into).collect())
        };
        let modules = names(&code["modules"]).unwrap_or_default().into_iter();
        let modules = modules.map(|name| Ok(Arc::from(fixtures::module(&name)?)));
        let children = names(&code["directors"]);
        Ok(Self {
            modules: modules.collect::<Result<_, String>>()?,
            children: children.map_or_else(|| all.clone(), |held| held.into_iter().collect()),
        })
    }
}

/// A director that a run is started of and nobody decides here, so its hash
/// is not known.
struct Elsewhere(String);

impl Director for Elsewhere {
    fn director_ref(&self) -> &str {
        &self.0
    }

    fn hash(&self) -> &'static str {
        ""
    }

    fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
        Ok(Vec::new())
    }
}

/// The directors that any of a row's programs starts, or its log.
fn named(given: &Value, found: &mut BTreeSet<String>) {
    match given {
        Value::Object(fields) => {
            if let Some(Value::String(director)) = given["child"].get("director") {
                found.insert(director.clone());
            }
            fields.values().for_each(|value| named(value, found));
        }
        Value::String(inline) => {
            let held = inline.strip_prefix("json:").map(serde_json::from_str);
            if let Some(Ok(value)) = held {
                named(&value, found);
            }
        }
        Value::Array(all) => all.iter().for_each(|value| named(value, found)),
        _ => {}
    }
}

/// An event of a row's log. The typed `step.started` always has an input, as
/// the protocol requires; one without is given a ref that is no step's record
/// either, so a reader finds as little there.
fn held(event: &Value) -> Value {
    let mut event = event.clone();
    if event["kind"] == "step.started" {
        if let Some(data) = event["data"].as_object_mut() {
            data.entry("input")
                .or_insert_with(|| json!({ "ref": "text:" }));
        }
    }
    event
}

/// The workflow that runs a program of the row's.
fn workflow(program: &Value, brings: Brings) -> Result<Workflow, String> {
    let program = Program::read(program)?;
    let function = move |flow: Flow, input: Value| program.clone().run(flow, input);
    let mut workflow = Workflow::new(REF, "1", function);
    for child in brings.children {
        workflow = workflow.child(Elsewhere(child));
    }
    for module in brings.modules {
        workflow = workflow.module(module);
    }
    Ok(workflow)
}

struct Run<'a> {
    log: Log,
    hash: String,
    given: &'a Value,
    /// The directors anything in the row starts.
    children: &'a BTreeSet<String>,
}

impl<'a> Run<'a> {
    fn of(given: &'a Value, children: &'a BTreeSet<String>) -> Result<Self, String> {
        let director = workflow(&given["program"], Brings::by(given, children)?)?;
        Ok(Self {
            log: Log::new(Arc::new(director), given)?,
            hash: "h1".into(),
            given,
            children,
        })
    }

    /// Records the version that decides, where it is another.
    fn resolve(&mut self, by: &Value) -> Result<(), String> {
        if self.log.state.status.director_hash.as_deref() == Some(&*self.hash) {
            return Ok(());
        }
        let declared = self.log.director.modules().iter().map(|module| {
            let spec = module.spec();
            json!({ "name": spec.name(), "version": spec.version() })
        });
        let declared: Vec<Value> = declared.collect();
        let data = json!({ "directorRef": REF, "directorHash": self.hash, "modules": declared });
        let resolved = json!({ "kind": "director.resolved", "data": data, "causationId": by });
        self.log.append(&resolved, true).map(drop)
    }

    fn decide(&mut self, cause: &Cause, by: &Event) -> Result<(), String> {
        if self.log.state.is_terminal() {
            return Ok(());
        }
        let id = json!(by.id);
        self.resolve(&id)?;
        self.log.step(cause, &id)?;
        if by.payload.kind() == "input.cancel" {
            let ended = json!({ "kind": "run.cancelled", "data": {}, "causationId": id });
            self.log.append(&ended, true)?;
        }
        Ok(())
    }

    /// Goes on under the code a deployment brings.
    fn deploy(&mut self, deployed: &Value) -> Result<(), String> {
        self.hash = text(deployed, "hash")?.into();
        // What it does not say of its own is as the row gave it.
        let mut code = deployed.clone();
        for own in ["modules", "directors"] {
            if let (None, Some(first)) = (code.get(own), self.given.get(own)) {
                code[own] = first.clone();
            }
        }
        let brings = Brings::by(&code, self.children)?;
        self.log.director = Arc::new(workflow(&deployed["program"], brings)?);
        Ok(())
    }

    fn feed(&mut self, fed: &Value) -> Result<(), String> {
        if let Some(deployed) = fed.get("deploy") {
            return self.deploy(deployed);
        }
        let Some(input) = fed.get("input") else {
            let (event, cause) = self.log.answer(&fed["outcome"])?;
            return self.decide(&cause, &event);
        };
        let input_id = input["data"]["inputId"].as_str().unwrap_or_default();
        // An input the log holds is not taken again.
        if self.log.state.input_ids.has(input_id) {
            return Ok(());
        }
        if let Some(refused) = self.log.refusal(input)? {
            // An executor records it in its place, and decides nothing on it.
            let data = json!({
                "inputId": input_id,
                "kind": input["kind"],
                "code": "invalid-transition",
                "rule": refused.rule.id(),
                "message": refused.message,
            });
            let refused = json!({ "kind": "input.refused", "data": data });
            return self.log.append(&refused, true).map(drop);
        }
        let event = self.log.append(input, true)?;
        let input = InputEvent::new(event.clone()).ok_or("no input")?;
        let of = Box::new(input);
        self.decide(&Cause::Input { event: of }, &event)
    }
}

/// Every inline value as a value: no language's order of keys is another's.
fn plain(value: Value) -> Value {
    match value {
        Value::Array(all) => all.into_iter().map(plain).collect(),
        Value::Object(all) => {
            let inline = all.get("ref").and_then(Value::as_str);
            let inline = inline.and_then(|held| held.strip_prefix("json:"));
            if let Some(Ok(value)) = inline.map(serde_json::from_str::<Value>) {
                return json!({ "json": value });
            }
            all.into_iter()
                .map(|(key, value)| (key, plain(value)))
                .collect()
        }
        value => value,
    }
}

fn reading(log: &[Event]) -> Value {
    match Reading::of(log) {
        Ok(reading) => json!(reading),
        Err(why) if matches!(why.code(), Some("blobs-absent" | "unread")) => {
            json!({ "unread": true })
        }
        Err(why) => json!({ "refused": { "code": why.code() } }),
    }
}

fn run(given: &Value) -> Shown {
    let mut children = BTreeSet::new();
    named(given, &mut children);
    let mut run = Run::of(given, &children)?;
    let log = given["log"].as_array();
    if let Some(log) = log {
        for event in log {
            run.log.append(&held(event), false)?;
        }
    } else {
        let trigger = json!({ "type": "manual", "payload": given["payload"] });
        let started = json!({ "directorRef": REF, "trigger": trigger });
        let begun = json!({ "kind": "run.started", "data": started });
        let begun = run.log.append(&begun, true)?;
        let at: IsoTime = begun.at.clone();
        run.decide(&Cause::Started { at }, &begun)?;
    }
    for fed in given["feed"].as_array().into_iter().flatten() {
        run.feed(fed)?;
    }
    let shown = run.log.shown(log.map_or(2, Vec::len)).map(|mut event| {
        let kind = event["kind"].as_str().unwrap_or_default();
        // An intent is no answer to an event, so it names none.
        if let (true, Some(event)) = (kind.starts_with("intent."), event.as_object_mut()) {
            event.shift_remove("causationId");
        }
        event["data"] = plain(event["data"].take());
        event
    });
    Ok(json!({ "log": shown.collect::<Vec<_>>(), "read": reading(&run.log.events) }))
}

/// No row's: a run whose log another engine wrote, gone on with by one cause.
/// It answers the whole log, for that engine to go on from there.
fn feed(given: &Value) -> Shown {
    let mut children = BTreeSet::new();
    named(given, &mut children);
    let mut run = Run::of(given, &children)?;
    run.hash = text(given, "hash")?.into();
    for event in given["log"].as_array().into_iter().flatten() {
        run.log.append(&held(event), false)?;
    }
    run.feed(&given["fed"])?;
    Ok(json!({ "log": run.log.events }))
}

fn read(given: &Value) -> Shown {
    // Of the workflow only its module is asked.
    let reader = Workflow::new(REF, "1", |_: Flow, (): ()| async { Ok(()) });
    let mut log = Log::new(Arc::new(reader), given)?;
    for event in given["log"].as_array().into_iter().flatten() {
        log.append(&held(event), false)?;
    }
    Ok(reading(&log.events))
}

/// The id of the step a workflow gives this name.
fn step_name(given: &Value) -> Shown {
    let named = |flow: Flow, name: String| async move { flow.message().named(name).await };
    let run = TestRun::start(Workflow::new(REF, "1", named), text(given, "name")?);
    let id: Option<&Id> = run.state().steps.keys().next();
    Ok(json!({ "id": id }))
}
