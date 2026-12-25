//! The stored workflows of `workflow/**/*.jsonl`: one loaded from a registry
//! written as data, then decided on a log or run on a feed of causes.

use std::sync::Arc;

use corbits_core::director::{Cause, Command, Director};
use corbits_core::document::{FunctionLibrary, LoadedDocument, Registry};
use corbits_core::event::classed::{InputEvent, IntentEvent, OutcomeEvent};
use corbits_core::event::{parse_event, Event, IsoTime};
use corbits_core::json::jcs;
use corbits_core::modules::{reduce_with, Module};
use corbits_core::state::RunState;
use corbits_core::time::{instant_ms, iso_ms};
use corbits_core::transition::{validate_transition, Refusal};
use corbits_core::WorkflowDocument;
use serde_json::{json, Value};

use crate::fixtures;
use crate::subject::{read, refused, text, Shown, Subject};

pub(super) const SUBJECTS: &[(&str, Subject)] = &[
    ("sdk.workflow.load", load),
    ("sdk.workflow.decide", decide),
    ("sdk.workflow.run", run),
    ("document.load", strictly),
    ("sdk.workflow.function", |given| {
        let args = given["args"].as_array().cloned().unwrap_or_default();
        Ok(match stubbed(&given["stub"], &args) {
            Ok(Some(returns)) => json!({ "returns": returns }),
            Ok(None) => json!({}),
            Err(throws) => json!({ "throws": throws }),
        })
    }),
];

/// What a function a row writes as data answers, or throws.
fn stubbed(stub: &Value, args: &[Value]) -> Result<Option<Value>, String> {
    match stub["fn"].as_str().unwrap_or_default() {
        "const" => Ok(stub.get("value").cloned()),
        "echo" => Ok(args.first().cloned()),
        "fail" => Err(stub["message"].as_str().unwrap_or_default().into()),
        _ => {
            let asked = jcs(&args.to_vec().into());
            let rows = stub["rows"].as_array().into_iter().flatten();
            let mut rows = rows.filter(|row| jcs(&row["args"]) == asked);
            let row = rows.next().ok_or_else(|| format!("no row for {asked}"))?;
            match row["throws"].as_str() {
                Some(throws) => Err(throws.into()),
                None => Ok(row.get("returns").cloned()),
            }
        }
    }
}

/// The functions a row writes as data.
struct Stubs {
    address: String,
    stubs: Vec<(String, Value)>,
}

impl FunctionLibrary for Stubs {
    fn address(&self) -> &str {
        &self.address
    }

    fn names(&self) -> Vec<String> {
        self.stubs.iter().map(|(name, _)| name.clone()).collect()
    }

    fn call(&self, name: &str, args: &[Value]) -> Result<Option<Value>, String> {
        let stub = self.stubs.iter().find(|(one, _)| one == name);
        stub.map_or(Ok(None), |(_, stub)| stubbed(stub, args))
    }
}

/// The registry a row writes as data.
fn registry(given: &Value) -> Result<Registry, String> {
    let held = &given["registry"];
    let all = |key: &str| held[key].as_array().cloned().unwrap_or_default();
    let stubs = held["functions"].as_object().into_iter().flatten();
    let stubs = stubs.map(|(name, stub)| (name.clone(), stub.clone()));
    let mut registry = Registry::new().library(Stubs {
        address: held["library"].as_str().unwrap_or("stubs").into(),
        stubs: stubs.collect(),
    });
    for director in all("directors") {
        registry = registry.director_elsewhere(text(&director, "ref")?, director["hash"].as_str());
    }
    for tool in all("tools") {
        registry = registry.tool_elsewhere(read(&tool)?);
    }
    for module in all("modules") {
        registry = registry.module(Arc::from(fixtures::module(&read::<String>(&module)?)?));
    }
    Ok(registry)
}

/// The workflow a row gives, or the code it is refused with.
fn loaded(given: &Value) -> Result<Result<LoadedDocument, Value>, String> {
    let registry = registry(given)?;
    let document = WorkflowDocument::from_json(given["workflow"].clone());
    let loaded = document.and_then(|document| registry.__load_for_rows(&document));
    let others = given["takesOver"].as_array().into_iter().flatten();
    let others = others.filter_map(Value::as_str);
    Ok(loaded
        .map(|loaded| loaded.takes_over(others))
        .map_err(|error| refused(error.code())))
}

/// No row's: a document's text as a program loads it, for `ts/documents.ts`
/// to compare hashes and refusals with the TypeScript SDK's.
fn strictly(given: &Value) -> Shown {
    let document = text(given, "text")?.parse::<WorkflowDocument>();
    let loaded = match &document {
        Ok(document) => registry(given)?.load(document),
        Err(why) => Err(why.clone()),
    };
    Ok(match loaded {
        Ok(loaded) => {
            json!({ "hash": loaded.hash(), "written": loaded.document().as_json().to_string() })
        }
        Err(why) => json!({ "code": why.code(), "problems": why.problems() }),
    })
}

fn load(given: &Value) -> Shown {
    Ok(match loaded(given)? {
        Ok(workflow) => json!({ "ref": workflow.director_ref() }),
        Err(refused) => refused,
    })
}

/// An event with the envelope a row leaves out: its seq from 1, its id
/// `e<seq>`, and its time the clock's plus a second for each.
fn filled(clock: &str, seq: u64, event: &Value) -> Result<Event, String> {
    let clock = IsoTime::new(clock).map_err(|error| error.to_string())?;
    let at = instant_ms(&clock).ok_or("a clock")? + i64::try_from(seq).unwrap_or_default() * 1000;
    let mut whole = json!({
        "v": 1, "runId": "run-1", "seq": seq, "id": format!("e{seq}"), "at": iso_ms(at),
        "actor": { "executorId": "exec", "lease": 1 },
    });
    for (key, value) in event.as_object().into_iter().flatten() {
        whole[key] = value.clone();
    }
    parse_event(whole).map_err(|error| error.to_string())
}

/// A log as it is written, and the state it folds to.
pub(super) struct Log {
    pub director: Arc<dyn Director>,
    clock: String,
    pub events: Vec<Event>,
    pub state: RunState,
}

impl Log {
    pub fn new(director: Arc<dyn Director>, given: &Value) -> Result<Self, String> {
        Ok(Self {
            director,
            clock: text(given, "clock")?.into(),
            events: Vec::new(),
            state: RunState::default(),
        })
    }

    pub fn append(&mut self, event: &Value, judged: bool) -> Result<Event, String> {
        let event = filled(&self.clock, self.events.len() as u64 + 1, event)?;
        if judged {
            let verdict = validate_transition(&self.state, &event);
            verdict.map_err(|broken| format!("{}: {broken}", event.payload.kind()))?;
        }
        let modules: Vec<&dyn Module> = self.director.modules().iter().map(AsRef::as_ref).collect();
        reduce_with(&mut self.state, &modules, &event).map_err(|error| error.to_string())?;
        self.events.push(event.clone());
        Ok(event)
    }

    /// Why the run cannot take the input now.
    pub fn refusal(&self, input: &Value) -> Result<Option<Refusal>, String> {
        let input = filled(&self.clock, self.events.len() as u64 + 1, input)?;
        Ok(validate_transition(&self.state, &input).err())
    }

    fn intent(&self, id: &str) -> Result<Event, String> {
        let mut intents = self.events.iter().filter(|event| {
            let intent = IntentEvent::new((*event).clone());
            intent.is_some_and(|intent| &*intent.intent().intent_id == id)
        });
        intents
            .next()
            .cloned()
            .ok_or_else(|| format!("no intent {id}"))
    }

    fn outcome(&self, event: Event) -> Result<Cause, String> {
        let event = OutcomeEvent::new(event).ok_or("no outcome")?;
        let intent = self.intent(&event.outcome().intent_id)?;
        let intent = IntentEvent::new(intent).ok_or("no intent")?;
        let (event, intent) = (Box::new(event), Box::new(intent));
        Ok(Cause::Outcome { event, intent })
    }

    fn decide(&self, cause: &Cause) -> Result<Vec<Command>, String> {
        let commands = self.director.decide(&self.state, cause);
        commands.map_err(|error| error.to_string())
    }

    /// Records what an intent came to: the event, and the cause it is.
    pub fn answer(&mut self, outcome: &Value) -> Result<(Event, Cause), String> {
        let intent = self.intent(text(outcome, "intentId")?)?;
        let kind = intent.payload.kind().replace("intent.", "outcome.");
        let written = json!({ "kind": kind, "data": outcome, "causationId": intent.id });
        let event = self.append(&written, true)?;
        let cause = self.outcome(event.clone())?;
        Ok((event, cause))
    }

    /// Every event after the first `skipped`, as a row shows it.
    pub fn shown(&self, skipped: usize) -> impl Iterator<Item = Value> + '_ {
        self.events.iter().skip(skipped).map(|event| {
            let mut event = json!(event);
            let mut shown = json!({ "kind": event["kind"], "data": event["data"] });
            if let by @ Value::String(_) = event["causationId"].take() {
                shown["causationId"] = by;
            }
            shown
        })
    }

    /// Decides, and appends each decision under its cause as an executor
    /// does.
    pub fn step(&mut self, cause: &Cause, by: &Value) -> Result<(), String> {
        if self.state.is_terminal() {
            return Ok(());
        }
        for command in self.decide(cause)? {
            let command = command.to_json();
            let mut event = match command["type"].as_str().unwrap_or_default() {
                "append" => command["event"].clone(),
                "issue" => {
                    let (port, op) = (text(&command, "port")?, text(&command, "op")?);
                    let data =
                        json!({ "intentId": command["intentId"], "input": command["input"] });
                    json!({ "kind": format!("intent.{port}.{op}"), "data": data })
                }
                "module"
                    if command["kind"]
                        .as_str()
                        .is_some_and(|kind| kind.starts_with("intent.")) =>
                {
                    let mut data =
                        json!({ "intentId": command["intentId"], "input": command["data"] });
                    if let Some(key) = command.get("key") {
                        data["key"] = key.clone();
                    }
                    json!({ "kind": command["kind"], "data": data })
                }
                "module" => json!({ "kind": command["kind"], "data": { "data": command["data"] } }),
                "complete" => match command.get("output") {
                    Some(output) => {
                        json!({ "kind": "run.completed", "data": { "output": output } })
                    }
                    None => json!({ "kind": "run.completed", "data": {} }),
                },
                _ => json!({ "kind": "run.failed", "data": { "error": command["error"] } }),
            };
            // An intent is no answer to an event, so it names none.
            if !text(&event, "kind")?.starts_with("intent.") {
                event["causationId"] = by.clone();
            }
            self.append(&event, true)?;
        }
        Ok(())
    }
}

fn decide(given: &Value) -> Shown {
    let workflow = match loaded(given)? {
        Ok(workflow) => workflow,
        Err(refused) => return Ok(refused),
    };
    let mut log = Log::new(Arc::new(workflow.clone()), given)?;
    for event in given["log"].as_array().into_iter().flatten() {
        log.append(event, false)?;
    }
    let cause = &given["cause"];
    let event = || {
        let seq = usize::try_from(cause["seq"].as_u64().unwrap_or_default()).unwrap_or_default();
        log.events
            .get(seq.wrapping_sub(1))
            .cloned()
            .ok_or("no such event")
    };
    let cause = match text(cause, "type")? {
        "started" => Cause::Started {
            at: read(&cause["at"])?,
        },
        "input" => {
            let event = InputEvent::new(event()?).ok_or("no input")?;
            Cause::Input {
                event: Box::new(event),
            }
        }
        _ => log.outcome(event()?)?,
    };
    let commands = log.decide(&cause)?;
    let commands: Vec<Value> = commands.iter().map(Command::to_json).collect();
    Ok(json!({ "commands": commands }))
}

fn run(given: &Value) -> Shown {
    let workflow = match loaded(given)? {
        Ok(workflow) => workflow,
        Err(refused) => return Ok(refused),
    };
    let mut log = Log::new(Arc::new(workflow.clone()), given)?;
    let reference = workflow.director_ref();
    let trigger = json!({ "type": "manual", "payload": given["payload"] });
    let started = json!({ "directorRef": reference, "trigger": trigger });
    let begun = log.append(&json!({ "kind": "run.started", "data": started }), true)?;
    let resolved = json!({ "directorRef": reference, "directorHash": "h" });
    let by = json!(begun.id);
    let resolved = json!({ "kind": "director.resolved", "data": resolved, "causationId": by });
    log.append(&resolved, true)?;
    let at = begun.at.clone();
    log.step(&Cause::Started { at }, &by)?;
    for fed in given["feed"].as_array().into_iter().flatten() {
        let (event, cause) = if let Some(input) = fed.get("input") {
            let event = log.append(input, true)?;
            let input = InputEvent::new(event.clone()).ok_or("no input")?;
            let event_of = Box::new(input);
            (event, Cause::Input { event: event_of })
        } else {
            log.answer(&fed["outcome"])?
        };
        log.step(&cause, &json!(event.id))?;
    }
    Ok(json!({ "log": log.shown(2).collect::<Vec<_>>() }))
}

/// The leave a loop has for its child as its run goes on under another
/// workflow: the corpus has the rows of a run step, and a loop is answered the
/// same.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::conformance_dir;

    const APPROVED: &str = "a-child-approved-goes-where-it-goes-now";
    const GATED: &str = "a-gate-for-a-child-is-cleared-by-a-change";

    /// What the corpus gives and answers for a run step `kid`, whose log is a
    /// loop's: it asked for its child as `loop-kid-1`.
    fn begun_as_a_loop(id: &str) -> (Value, Value) {
        let rows = conformance_dir().join("workflow/decide/changed.jsonl");
        let rows = std::fs::read_to_string(rows).unwrap();
        let mut rows = rows.lines().map(|row| serde_json::from_str(row).unwrap());
        let row: Value = rows.find(|row: &Value| row["id"] == id).unwrap();
        let given = row["given"].to_string().replace("run-kid-1", "loop-kid-1");
        (serde_json::from_str(&given).unwrap(), row["answer"].clone())
    }

    /// The same, of a workflow whose step is a loop still.
    fn looped(id: &str) -> (Value, Value) {
        let (mut given, answer) = begun_as_a_loop(id);
        let kid = &mut given["workflow"]["steps"]["kid"];
        *kid = json!({ "loop": kid["run"], "while": "again", "maxIterations": 3 });
        given["registry"] = json!({ "functions": { "again": { "fn": "const", "value": true } } });
        (given, answer)
    }

    /// The answer without the words of its errors, which the corpus leaves open.
    fn unworded(mut answer: Value) -> Value {
        for command in answer["commands"].as_array_mut().unwrap() {
            for at in ["/event/data/error/message", "/error/message"] {
                if let Some(message) = command.pointer_mut(at) {
                    *message = Value::Null;
                }
            }
        }
        answer
    }

    #[test]
    fn a_loops_leave_is_void_as_its_run_goes_on_under_another_workflow() {
        for id in [APPROVED, GATED] {
            for (given, answer) in [looped(id), begun_as_a_loop(id)] {
                let said = decide(&given).unwrap();
                assert_eq!(unworded(said), unworded(answer), "{id}");
            }
        }
    }

    #[test]
    fn a_loop_that_used_its_leave_or_needed_none_goes_on_under_another_workflow() {
        for has_asked in [true, false] {
            let (mut given, _) = looped(APPROVED);
            let log = given["log"].as_array().unwrap();
            let mut log = log[..if has_asked { 6 } else { 5 }].to_vec();
            if has_asked {
                let result = json!({ "ok": true, "output": { "decision": "allow" } });
                log.push(json!({
                    "kind": "outcome.access.decide",
                    "data": { "intentId": "loop-kid-1", "result": result },
                    "causationId": "e6",
                }));
            }
            log.push(json!({
                "kind": "child.spawned",
                "data": {
                    "childRunId": "run-1-kid-1",
                    "directorRef": "editor",
                    "stepId": "kid",
                    "input": { "ref": "json:{}" },
                },
            }));
            let end = json!({ "status": "completed", "output": { "ref": "text:hi" } });
            log.push(json!({
                "kind": "input.childEnded",
                "data": { "inputId": "i1", "childRunId": "run-1-kid-1", "end": end },
            }));
            let seq = log.len();
            log.push(json!({
                "kind": "director.resolved",
                "data": { "directorRef": "w", "directorHash": "h2" },
                "causationId": format!("e{seq}"),
            }));
            given["log"] = log.into();
            given["cause"] = json!({ "type": "input", "seq": seq });
            let said = decide(&given).unwrap();
            let event = &said["commands"][0]["event"];
            assert_eq!(event["kind"], "child.spawned", "{said}");
            assert_eq!(event["data"]["childRunId"], "run-1-kid-2");
            assert_eq!(event["data"]["directorRef"], "editor");
        }
    }
}
