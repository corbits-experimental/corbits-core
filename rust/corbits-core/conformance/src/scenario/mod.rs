//! `executor.scenario`: this crate's executor given a scripted world. The
//! steps are performed in turn, each once every executor rests, and what
//! happened is answered whole; judging it is the row's.

mod ports;
mod world;

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{BufRead, Write};
use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio::task::JoinSet;

use self::ports::{
    ids, Decision, Fault, Resolving, Script, Scripted, ScriptedModule, Stores, WorldBlobs,
};
use self::world::{CallScript, World, PATIENCE};
use super::fixtures::module;
use crate::json::{object, to_json};
use corbits_core::event::{
    parse_event, parse_new_event, Event, Id, IsoTime, Name, NewInput, Op, FORMAT,
};
use corbits_core::executor::{Executor, ExecutorOptions};
use corbits_core::ports::driven::ModuleAdapter;
use corbits_core::ports::{
    AppendRequest, AppendResult, Inbox, LogStore, NodeInbox, PullRequest, ReadRequest,
};
use corbits_core::state::{reduce, RunState};
use corbits_core::transition::validate_transition;

/// Every scenario's run.
const RUN_ID: &str = "run-1";
/// A scenario's lease when it names none.
const TTL_MS: u64 = 60_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Given {
    clock: IsoTime,
    lease_ttl_ms: Option<u64>,
    log: Vec<Entry>,
    director: DirectorScript,
    blobs: Option<BTreeMap<String, String>>,
    executors: BTreeMap<String, ExecutorSpec>,
    #[serde(default)]
    calls: HashMap<String, Scripts>,
    steps: Vec<Step>,
}

/// An event as a scenario writes it; the rest of its envelope is filled
/// by rule.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    seq: u64,
    at: Option<IsoTime>,
    kind: String,
    actor: Value,
    cause: Option<u64>,
    data: Value,
    blobs: Option<Value>,
    v: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DirectorScript {
    #[serde(rename = "ref")]
    reference: String,
    hash: String,
    decisions: Vec<Decision>,
    #[serde(default)]
    modules: Vec<String>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ExecutorSpec {
    resolves: Option<bool>,
    hash: Option<String>,
    #[serde(default)]
    fail_unresolved: bool,
    ports: Option<Vec<String>>,
    #[serde(default)]
    adapters: HashMap<String, Served>,
    #[serde(default)]
    previous: Vec<String>,
}

/// The ops of a module an executor's adapter has: some, or every one.
#[derive(Deserialize)]
#[serde(untagged)]
enum Served {
    Ops(HashSet<String>),
    Every(bool),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Scripts {
    Each(VecDeque<CallScript>),
    One(Box<CallScript>),
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Run(String),
    Push(Value),
    Answer(String),
    Expire(bool),
    Fault(HashMap<String, Fault>),
    Await(String),
    Wait(u64),
    Stop(String),
}

/// What a world saw of its executors.
#[derive(Debug, Serialize)]
pub struct Answer {
    /// Each `run` step's, in step order.
    pub results: Vec<Value>,
    /// What was appended, past the starting log.
    pub log: Vec<Value>,
    pub calls: Vec<Value>,
    pub releases: Vec<Value>,
    /// The ids of the inputs still queued.
    pub inbox: Vec<String>,
    pub order: Vec<String>,
    /// What an executor asked for that no script foresaw, or did before it
    /// might.
    pub problems: Vec<String>,
    /// The run's whole log.
    #[serde(skip)]
    pub events: Vec<Event>,
}

/// `{ "$text": [parts] }` is any string holding each part and
/// `{ "$exact": value }` is `value` with no key more. With `partial`, an
/// object needs only the keys `expected` names, at any depth; an array is
/// always whole, item for item.
pub fn matches(actual: &Value, expected: &Value, partial: bool) -> bool {
    match expected {
        Value::Object(pattern) => {
            if let Some((key, value)) = pattern.iter().next().filter(|_| pattern.len() == 1) {
                match (key.as_str(), value) {
                    ("$text", Value::Array(parts)) => {
                        let holds = |text: &str| {
                            let mut parts = parts.iter().filter_map(Value::as_str);
                            parts.all(|part| text.contains(part))
                        };
                        return actual.as_str().is_some_and(holds);
                    }
                    ("$exact", value) => return matches(actual, value, false),
                    _ => {}
                }
            }
            let Value::Object(actual) = actual else {
                return false;
            };
            (partial || actual.len() == pattern.len())
                && (pattern.iter()).all(|(key, expected)| {
                    let held = actual.get(key);
                    held.is_some_and(|actual| matches(actual, expected, partial))
                })
        }
        Value::Array(items) => {
            let same = |actual: &Vec<Value>| {
                let mut pairs = actual.iter().zip(items);
                actual.len() == items.len() && pairs.all(|(a, e)| matches(a, e, partial))
            };
            actual.as_array().is_some_and(same)
        }
        _ => actual == expected,
    }
}

fn run_id() -> Id {
    Id::new(RUN_ID).expect("an id")
}

type Returned = watch::Receiver<Option<Value>>;

/// One scenario's world, its executors made on first use.
struct Stage {
    given: Given,
    world: Arc<World>,
    stores: Arc<Stores>,
    blobs: Option<Arc<WorldBlobs>>,
    script: Arc<Script>,
    /// In the order they were made.
    executors: Vec<(String, Arc<Executor>)>,
    /// Each `run` step's result, once it returns, in step order.
    runs: Vec<Returned>,
    latest: HashMap<String, Returned>,
}

impl Stage {
    fn new(mut given: Given) -> Result<Self, String> {
        let world = Arc::new(World::default());
        world.book().ledger.starting = true;
        world.book().scripts = (std::mem::take(&mut given.calls).into_iter())
            .map(|(intent_id, scripts)| match scripts {
                Scripts::One(script) => (intent_id, [*script].into()),
                Scripts::Each(scripts) => (intent_id, scripts),
            })
            .collect();
        let leases = given.log.iter().filter_map(|e| e.actor["lease"].as_u64());
        let formats = given.log.iter().filter_map(|e| Some((e.seq, e.v?)));
        let stores = Stores::new(
            world.clone(),
            leases.max().unwrap_or(0),
            given.clock.clone(),
            formats.collect(),
        );
        let blobs = match &given.blobs {
            Some(blobs) => Some(Arc::new(WorldBlobs::new(world.clone(), blobs)?)),
            None => None,
        };
        let script = Script::new(
            world.clone(),
            given.director.reference.clone(),
            std::mem::take(&mut given.director.decisions),
            &given.director.modules,
        )?;
        Ok(Self {
            given,
            world,
            stores: Arc::new(stores),
            blobs,
            script: Arc::new(script),
            executors: Vec::new(),
            runs: Vec::new(),
            latest: HashMap::new(),
        })
    }

    /// The event a starting entry stands for, `seq` and all.
    fn event(&self, entry: &Entry) -> Value {
        object([
            ("v", Some(json!(FORMAT))),
            ("runId", Some(json!(RUN_ID))),
            ("seq", Some(json!(entry.seq))),
            ("id", Some(json!(format!("e{}", entry.seq)))),
            (
                "at",
                Some(json!(entry.at.as_ref().unwrap_or(&self.given.clock))),
            ),
            ("actor", Some(entry.actor.clone())),
            ("kind", Some(json!(entry.kind))),
            ("data", Some(entry.data.clone())),
            (
                "causationId",
                entry.cause.map(|seq| json!(format!("e{seq}"))),
            ),
            ("blobs", entry.blobs.clone()),
        ])
    }

    /// Appends the starting log, each event checked as one a node or an
    /// executor could have written.
    async fn begin(&self) -> Result<(), String> {
        let mut state = RunState::default();
        for entry in &self.given.log {
            let start = format!("start seq {}", entry.seq);
            let mut event = self.event(entry);
            let logged = parse_event(event.clone()).map_err(|e| format!("{start}: {e}"))?;
            validate_transition(&state, &logged).map_err(|e| format!("{start}: {e}"))?;
            reduce(&mut state, &logged);
            if let Value::Object(fields) = &mut event {
                fields.shift_remove("seq");
            }
            let events = vec![parse_new_event(event).map_err(|e| format!("{start}: {e}"))?];
            let request =
                AppendRequest::new(run_id(), logged.actor.lease.get(), entry.seq - 1, events);
            match self.stores.appended(request).await {
                Ok(AppendResult::Ok { .. }) => {}
                other => return Err(format!("{start}: {other:?}")),
            }
        }
        self.world.book().ledger.starting = false;
        Ok(())
    }

    fn executor(&mut self, name: &str) -> Result<Arc<Executor>, String> {
        if let Some((_, executor)) = self.executors.iter().find(|(held, _)| held == name) {
            return Ok(executor.clone());
        }
        let spec = (self.given.executors.get(name)).ok_or_else(|| format!("no executor {name}"))?;
        let executor_id = Name::new(name).map_err(|e| format!("executor {name:?}: {e}"))?;
        let stores = &self.stores;
        let mut options =
            ExecutorOptions::new(executor_id, stores.clone(), stores.clone(), stores.clone());
        let scripted = Scripted {
            world: self.world.clone(),
            executor: name.into(),
        };
        let given = |port: &str| {
            let named = spec.ports.as_ref();
            named.is_none_or(|named| named.iter().any(|name| name == port))
        };
        for port in Op::ALL
            .iter()
            .map(|op| op.port())
            .filter(|port| given(port))
        {
            options.driven = options.driven.with(port, Arc::new(scripted.clone()));
        }
        for (name, served) in &spec.adapters {
            let ops = match served {
                Served::Ops(ops) => ops.clone(),
                Served::Every(false) => HashSet::new(),
                Served::Every(true) => module(name)?.spec().ops().keys().cloned().collect(),
            };
            let adapter = ScriptedModule {
                ports: scripted.clone(),
                name: name.clone(),
                ops,
            };
            let adapter: Arc<dyn ModuleAdapter> = Arc::new(adapter);
            options.modules.insert(name.clone(), adapter);
        }
        options.blobs = self.blobs.clone().map(|blobs| blobs as _);
        options.directors = Arc::new(Resolving {
            script: self.script.clone(),
            executor: name.into(),
            resolves: spec.resolves != Some(false),
            hash: (spec.hash.clone()).unwrap_or_else(|| self.given.director.hash.clone()),
            previous: spec.previous.clone(),
        });
        let clock = self.given.clock.clone();
        options.clock = Arc::new(move || clock.clone());
        options.ids = ids(name);
        options.fail_unresolved = spec.fail_unresolved;
        options.lease_ttl = Duration::from_millis(self.given.lease_ttl_ms.unwrap_or(TTL_MS));
        let executor = Arc::new(Executor::new(options));
        self.executors.push((name.to_string(), executor.clone()));
        Ok(executor)
    }

    async fn perform(&mut self, step: Step) -> Result<(), String> {
        match step {
            Step::Run(name) => {
                let executor = self.executor(&name)?;
                let (done, result) = watch::channel(None);
                tokio::spawn(async move {
                    let returned = match executor.run(&run_id()).await {
                        Ok(result) => to_json(&result),
                        Err(_) => json!("rejects"),
                    };
                    let _ = done.send(Some(returned));
                });
                self.runs.push(result.clone());
                self.latest.insert(name, result);
            }
            Step::Push(input) => {
                let input = NewInput::new(input).map_err(|error| error.to_string())?;
                self.world.book().push(&input);
                let queued = self.stores.inbox.push(&run_id(), input, None).await;
                let queued = queued.map_err(|error| error.to_string())?;
                queued.map_err(|refused| refused.message)?;
                self.world.moved();
            }
            Step::Answer(intent_id) => self.world.answer(&intent_id),
            Step::Expire(false) => {}
            Step::Expire(true) => self.stores.expire(),
            Step::Fault(faults) => self.stores.set(&faults),
            Step::Await(name) => {
                if let Some(run) = self.latest.get_mut(&name) {
                    returned(run).await?;
                }
            }
            Step::Wait(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
            Step::Stop(name) => {
                let executor = self.executor(&name)?;
                let stopped = tokio::time::timeout(PATIENCE, executor.stop()).await;
                stopped.map_err(|_| "an executor never stopped")?;
            }
        }
        Ok(())
    }

    async fn perform_all(&mut self) -> Result<(), String> {
        for step in std::mem::take(&mut self.given.steps) {
            self.perform(step).await?;
            self.world.settle().await?;
        }
        Ok(())
    }

    /// Stops every executor at once, in the order they were made: what each
    /// does last, it does in that order.
    async fn stop(&self) -> Result<(), String> {
        let mut stopping = JoinSet::new();
        for (name, executor) in &self.executors {
            let (name, executor) = (name.clone(), executor.clone());
            stopping.spawn(async move {
                let stopped = tokio::time::timeout(PATIENCE, executor.stop()).await;
                stopped.map_err(|_| format!("executor {name} never stopped"))
            });
        }
        while let Some(stopped) = stopping.join_next().await {
            stopped.map_err(|error| format!("an executor could not stop: {error}"))??;
        }
        Ok(())
    }

    async fn observed(mut self) -> Result<Answer, String> {
        let mut problems = std::mem::take(&mut self.world.book().problems);
        if self.script.left() > 0 {
            problems.push(format!("{} decisions never asked for", self.script.left()));
        }
        let read = ReadRequest::new(run_id());
        let events = self
            .stores
            .log
            .read(read)
            .await
            .map_err(|e| e.to_string())?;
        let seq_of: HashMap<&str, u64> = events.iter().map(|e| (e.id.as_str(), e.seq)).collect();
        if seq_of.len() != events.len() {
            problems.push("an event id repeats".into());
        }
        let appended = events.iter().skip(self.given.log.len());
        let log = appended
            .map(|event| entry_of(event, &seq_of, &self.given.clock, &mut problems))
            .collect();
        let mut results = Vec::new();
        for run in &mut self.runs {
            results.push(returned(run).await?);
        }
        let pull = PullRequest::new(run_id(), NonZeroU64::MAX);
        let queued = self
            .stores
            .inbox
            .pull(pull)
            .await
            .map_err(|e| e.to_string())?;
        let mut book = self.world.book();
        let mut calls = std::mem::take(&mut book.calls);
        calls.sort_by_key(|call| book.seq_of(&call.intent_id));
        Ok(Answer {
            results,
            log,
            calls: calls.iter().map(world::CallRecord::json).collect(),
            releases: std::mem::take(&mut book.releases),
            inbox: queued.iter().map(|i| i.input_id().to_string()).collect(),
            order: std::mem::take(&mut book.order),
            problems,
            events: events.clone(),
        })
    }
}

/// Waits for a run to return.
async fn returned(result: &mut Returned) -> Result<Value, String> {
    match tokio::time::timeout(PATIENCE, result.wait_for(Option::is_some)).await {
        Err(_) => Err("a run never returned".into()),
        Ok(Err(_)) => Err("a run panicked".into()),
        Ok(Ok(returned)) => Ok(returned.clone().unwrap_or_default()),
    }
}

/// An appended event as a scenario writes it, once the fields filled by
/// rule are checked.
fn entry_of(
    event: &Event,
    seq_of: &HashMap<&str, u64>,
    clock: &IsoTime,
    problems: &mut Vec<String>,
) -> Value {
    let mut broken = |what: String| problems.push(format!("seq {}: {what}", event.seq));
    if event.v() != FORMAT {
        broken(format!("v {}", event.v()));
    }
    if event.run_id.as_str() != RUN_ID {
        broken(format!("run {}", event.run_id));
    }
    if event.at != *clock {
        broken(format!("at {}, not the clock's", event.at));
    }
    let cause = event.causation_id.as_ref().and_then(|id| {
        let cause = seq_of.get(id.as_str());
        if cause.is_none() {
            broken(format!("causationId {id} names no event"));
        }
        cause
    });
    let mut wire = to_json(event);
    let mut field = |key: &str| wire.get_mut(key).map(Value::take);
    object([
        ("seq", Some(json!(event.seq))),
        ("kind", field("kind")),
        ("actor", field("actor")),
        ("cause", cause.map(|seq| json!(seq))),
        ("data", field("data")),
        ("blobs", field("blobs")),
    ])
}

/// Runs a world, `{ clock, log, director, executors, steps, ... }`, on this
/// crate's executor.
pub async fn observe(world: Value) -> Result<Answer, String> {
    let given: Given = serde_json::from_value(world).map_err(|error| error.to_string())?;
    let mut stage = Stage::new(given)?;
    stage.begin().await?;
    let performed = stage.perform_all().await;
    let stopped = stage.stop().await;
    performed?;
    stopped?;
    stage.observed().await
}

/// Answers `executor.scenario` a line at a time (`scenario.row`).
pub fn serve_executor(input: impl BufRead, mut output: impl Write) -> std::io::Result<()> {
    // One thread, so that a rest is one: nothing runs beside the world. Its
    // clock moves only when every task waits, so a lease of a few
    // milliseconds is renewed however slow the machine is.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()?;
    super::rows::serve(input, &mut output, &["executor.scenario"], |_, given| {
        let observed = runtime.block_on(observe(given.clone()));
        Ok(observed.map(|answer| to_json(&answer)))
    })
}
