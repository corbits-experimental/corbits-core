//! The executor scenarios, read from
//! their folder and run on this crate's executor over its memory log store
//! and inbox, with each scenario's director, driven ports and lease. Nothing
//! moves by wall time: the world moves a step once every executor rests.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use interchange::director::{Cause, Command, Director, DirectorError, Directors};
use interchange::event::{
    parse_event, parse_new_event, Event, Id, IsoTime, Name, NewInput, Op, PortResult,
};
use interchange::executor::{Executor, ExecutorOptions, RunResult};
use interchange::ports::driven::{DrivenPort, PortContext};
use interchange::ports::memory::{MemoryInbox, MemoryLogStore};
use interchange::ports::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, False, Inbox, Lease,
    LeaseLost, LogStore, PortCall, PortError, PullRequest, ReadRequest, ReleaseRequest,
    RenewRequest, RenewResult, True,
};
use interchange::state::{reduce, RunState};
use interchange::transition::validate_transition;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::sync::{oneshot, watch};
use tokio_util::sync::CancellationToken;

use super::conformance;

/// Every scenario's run.
const RUN_ID: &str = "run-1";
/// A scenario's lease when it names none.
const TTL_MS: u64 = 60_000;
/// How long an executor may take to rest, or a run to return, before the
/// scenario fails: it waits on something the world will never do.
const PATIENCE: Duration = Duration::from_secs(10);
/// Polls of the runtime with nothing new that make a rest.
const QUIET: u32 = 3;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Scenario {
    pub id: String,
    pub rule: String,
    pub section: String,
    clock: IsoTime,
    lease_ttl_ms: Option<u64>,
    log: Vec<Entry>,
    director: DirectorScript,
    executors: BTreeMap<String, ExecutorSpec>,
    #[serde(default)]
    calls: HashMap<String, Scripts>,
    steps: Vec<Step>,
    expect: Expect,
}

/// An event as a scenario writes it; the rest of its envelope is filled
/// by rule.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    seq: u64,
    kind: String,
    actor: Value,
    cause: Option<u64>,
    data: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DirectorScript {
    #[serde(rename = "ref")]
    reference: String,
    hash: String,
    decisions: Vec<Decision>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    cause: Value,
    state: Option<Value>,
    commands: Option<Vec<Value>>,
    throws: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ExecutorSpec {
    resolves: Option<bool>,
    hash: Option<String>,
    fail_unresolved: Option<bool>,
    ports: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Scripts {
    One(CallScript),
    Each(Vec<CallScript>),
}

/// How one call of an intent is answered.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct CallScript {
    answer: Option<Value>,
    #[serde(default)]
    held: bool,
    throws: Option<String>,
    #[serde(default)]
    hang: bool,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Step {
    Run {
        run: String,
        result: Value,
    },
    Push {
        push: Value,
    },
    Answer {
        answer: String,
    },
    Expire {
        expire: bool,
    },
    Await {
        #[serde(rename = "await")]
        wait: String,
    },
    Stop {
        stop: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Expect {
    log: Vec<Value>,
    calls: Option<Vec<Value>>,
    releases: Option<Vec<Value>>,
    inbox: Option<Vec<String>>,
}

/// Every scenario in the folder, read at run time, by file name: each read,
/// or why it could not be.
pub fn scenarios() -> Vec<(String, Result<Scenario, String>)> {
    let mut paths: Vec<_> = std::fs::read_dir(conformance("scenarios"))
        .expect("the scenarios are in the repository")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    paths
        .iter()
        .map(|path| {
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            let read = std::fs::read_to_string(path).map_err(|e| e.to_string());
            let scenario = read.and_then(|text| {
                let scenario: Scenario = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                if scenario.id == name {
                    Ok(scenario)
                } else {
                    Err(format!("its id is {}, not its file's name", scenario.id))
                }
            });
            (name, scenario)
        })
        .collect()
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
                        return actual.as_str().is_some_and(|text| {
                            (parts.iter())
                                .all(|part| part.as_str().is_some_and(|p| text.contains(p)))
                        })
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
                    actual
                        .get(key)
                        .is_some_and(|actual| matches(actual, expected, partial))
                })
        }
        Value::Array(items) => match actual {
            Value::Array(actual) => {
                actual.len() == items.len()
                    && actual
                        .iter()
                        .zip(items)
                        .all(|(a, e)| matches(a, e, partial))
            }
            _ => false,
        },
        _ => actual == expected,
    }
}

/// What the world counts: store calls in flight, and anything settled or
/// made, which moves the executor on.
#[derive(Default)]
struct World {
    activity: AtomicU64,
    busy: AtomicU64,
    calls: Mutex<Vec<CallRecord>>,
    scripts: Mutex<HashMap<String, VecDeque<CallScript>>>,
    releases: Mutex<Vec<Value>>,
    problems: Mutex<Vec<String>>,
}

/// A driven call as the scenario observes it.
struct CallRecord {
    executor: String,
    op: Op,
    intent_id: Id,
    input: Value,
    context: Value,
    aborted: bool,
    done: bool,
    /// Answered at the next rest; otherwise by a step, or never.
    auto: bool,
    script: Option<CallScript>,
    deliver: Option<oneshot::Sender<()>>,
    signal: CancellationToken,
}

impl CallRecord {
    fn json(&self) -> Value {
        let (port, op) = self.op.name().split_once('.').unwrap();
        json!({
            "executor": self.executor, "port": port, "op": op, "intentId": self.intent_id,
            "input": self.input, "context": self.context, "aborted": self.aborted(),
        })
    }

    /// Aborted before it answered: as the port saw it, or aborted by a
    /// halt that dropped it without waiting for its answer.
    fn aborted(&self) -> bool {
        self.aborted || (!self.done && self.signal.is_cancelled())
    }

    fn answerable(&self) -> bool {
        !self.done && self.script.as_ref().is_some_and(|s| !s.hang)
    }
}

impl World {
    fn moved(&self) {
        self.activity.fetch_add(1, Ordering::SeqCst);
    }

    fn problem(&self, problem: String) {
        self.problems.lock().unwrap().push(problem);
    }

    /// Resolves once nothing moved and no store call was in flight over
    /// `QUIET` polls of the runtime.
    async fn rest(&self) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + PATIENCE;
        let (mut seen, mut quiet) = (u64::MAX, 0);
        while quiet < QUIET {
            if tokio::time::Instant::now() >= deadline {
                return Err(format!("the executors never rested within {PATIENCE:?}"));
            }
            tokio::task::yield_now().await;
            let activity = self.activity.load(Ordering::SeqCst);
            let still = self.busy.load(Ordering::SeqCst) == 0 && activity == seen;
            quiet = if still { quiet + 1 } else { 0 };
            seen = activity;
        }
        Ok(())
    }

    /// Rests, then answers each call due an answer at a rest, the earliest
    /// made first, resting after each.
    async fn settle(&self) -> Result<(), String> {
        loop {
            self.rest().await?;
            let due =
                (self.calls.lock().unwrap().iter()).position(|call| call.auto && call.answerable());
            match due {
                Some(index) => self.deliver(index),
                None => return Ok(()),
            }
        }
    }

    /// The step `{ answer }`: the earliest held call of `intent_id`.
    fn answer(&self, intent_id: &str) {
        let held = (self.calls.lock().unwrap().iter())
            .position(|call| *call.intent_id == *intent_id && !call.auto && call.answerable());
        match held {
            Some(index) => self.deliver(index),
            None => self.problem(format!("no held call of {intent_id} to answer")),
        }
    }

    fn deliver(&self, index: usize) {
        let mut calls = self.calls.lock().unwrap();
        let call = &mut calls[index];
        call.done = true;
        if let Some(deliver) = call.deliver.take() {
            let _ = deliver.send(());
        }
        self.moved();
    }
}

/// The driven ports of one executor: every op answers as `calls` scripts
/// its intent.
struct ScriptedPort {
    world: Arc<World>,
    executor: String,
}

#[async_trait]
impl DrivenPort for ScriptedPort {
    async fn call(
        &self,
        op: Op,
        input: Value,
        context: PortContext,
        signal: CancellationToken,
    ) -> Result<PortResult<Value>, PortError> {
        let world = &self.world;
        let intent_id = context.intent_id.clone();
        let intent = intent_id.clone();
        let script = (world.scripts.lock().unwrap().get_mut(intent_id.as_str()))
            .and_then(VecDeque::pop_front);
        if script.is_none() {
            world.problem(format!(
                "{} called {op} for {intent_id}, unscripted",
                self.executor
            ));
        }
        let (deliver, delivered) = oneshot::channel();
        let index = {
            let mut calls = world.calls.lock().unwrap();
            calls.push(CallRecord {
                executor: self.executor.clone(),
                op,
                intent_id,
                input,
                context: serde_json::to_value(&context).unwrap(),
                aborted: false,
                done: false,
                auto: script.as_ref().is_some_and(|s| !s.hang && !s.held),
                script: script.clone(),
                deliver: Some(deliver),
                signal: signal.clone(),
            });
            calls.len() - 1
        };
        world.moved();
        tokio::select! {
            () = signal.cancelled() => {}
            _ = delivered => {}
        }
        {
            let mut calls = world.calls.lock().unwrap();
            let call = &mut calls[index];
            if !call.done {
                // A driven op answers an aborted signal `aborted` (§4.4).
                call.aborted = true;
                call.done = true;
                world.moved();
                return Ok(PortResult::Err(interchange::event::Failure::new(
                    "aborted", "aborted",
                )));
            }
        }
        let script = script.expect("only a scripted call is answered");
        match (script.throws, script.answer) {
            (Some(thrown), _) => Err(PortError(thrown)),
            (None, Some(answer)) => serde_json::from_value(answer).map_err(|error| {
                let problem = format!("{intent}'s scripted answer is no PortResult: {error}");
                world.problem(problem.clone());
                PortError(problem)
            }),
            (None, None) => {
                let problem = format!("{intent}'s call script neither answers nor throws");
                world.problem(problem.clone());
                Err(PortError(problem))
            }
        }
    }
}

/// The scenario's director, its hash as each executor is told: one script
/// of decisions, taken in order whichever executor decides.
struct ScriptedDirector {
    reference: String,
    hash: String,
    decisions: Arc<Mutex<VecDeque<Decision>>>,
    taken: Arc<AtomicU64>,
    world: Arc<World>,
}

impl Director for ScriptedDirector {
    fn director_ref(&self) -> &str {
        &self.reference
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let taken = self.taken.fetch_add(1, Ordering::SeqCst) + 1;
        let (cause, state) = (
            serde_json::to_value(cause).unwrap(),
            serde_json::to_value(state).unwrap(),
        );
        let Some(decision) = self.decisions.lock().unwrap().pop_front() else {
            self.world
                .problem(format!("decide {taken} is not scripted: {cause}"));
            return Ok(Vec::new());
        };
        if !matches(&cause, &decision.cause, true) {
            self.world.problem(format!("decide {taken}: cause {cause}"));
        }
        if decision
            .state
            .as_ref()
            .is_some_and(|pattern| !matches(&state, pattern, true))
        {
            self.world.problem(format!("decide {taken}: state {state}"));
        }
        if let Some(thrown) = decision.throws {
            return Err(DirectorError::Threw(thrown));
        }
        let commands = decision.commands.unwrap_or_default().into_iter();
        Ok(commands.map(Command::from_json).collect::<Result<_, _>>()?)
    }
}

/// The run's lease, the runner's own: handed out in turn above every lease
/// in the starting log, held until released or expired.
struct ScenarioLease {
    world: Arc<World>,
    state: Mutex<LeaseState>,
}

struct LeaseState {
    last: u64,
    holder: Option<(Name, u64)>,
    holders: HashMap<u64, String>,
}

impl ScenarioLease {
    /// The step `{ expire }`: the holder is let go, as by a lease that ran out.
    fn expire(&self) {
        self.state.lock().unwrap().holder = None;
    }
}

#[async_trait]
impl Lease for ScenarioLease {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.world.moved();
        let mut lease = self.state.lock().unwrap();
        if let Some((held_by, _)) = &lease.holder {
            return Ok(AcquireResult::Held {
                ok: False,
                held_by: held_by.clone(),
            });
        }
        lease.last += 1;
        let granted = lease.last;
        lease.holders.insert(granted, req.executor_id.to_string());
        lease.holder = Some((req.executor_id, granted));
        Ok(AcquireResult::Acquired {
            ok: True,
            lease: granted,
            expires_at: IsoTime::new("2100-01-01T00:00:00.000Z").unwrap(),
        })
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.world.moved();
        let lease = self.state.lock().unwrap();
        let holds = lease
            .holder
            .as_ref()
            .is_some_and(|(_, held)| *held == req.lease);
        Ok(if holds {
            RenewResult::Renewed {
                ok: True,
                expires_at: IsoTime::new("2100-01-01T00:00:00.000Z").unwrap(),
            }
        } else {
            RenewResult::Lost {
                ok: False,
                error: LeaseLost::LeaseLost,
            }
        })
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<()> {
        self.world.moved();
        let mut lease = self.state.lock().unwrap();
        let executor =
            (lease.holders.get(&req.lease).cloned()).unwrap_or_else(|| req.lease.to_string());
        let release = json!({ "executor": executor, "unfinished": req.unfinished });
        self.world.releases.lock().unwrap().push(release);
        if lease
            .holder
            .as_ref()
            .is_some_and(|(_, held)| *held == req.lease)
        {
            lease.holder = None;
        }
        Ok(())
    }
}

/// The memory log store and inbox, each call counted busy until it
/// settles, but a pull that waits, which waits on the world.
struct Tracked<T> {
    inner: Arc<T>,
    world: Arc<World>,
}

impl<T> Tracked<T> {
    async fn track<R>(&self, waits: bool, call: impl std::future::Future<Output = R>) -> R {
        if !waits {
            self.world.busy.fetch_add(1, Ordering::SeqCst);
        }
        let result = call.await;
        if !waits {
            self.world.busy.fetch_sub(1, Ordering::SeqCst);
        }
        self.world.moved();
        result
    }
}

#[async_trait]
impl LogStore for Tracked<MemoryLogStore> {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.track(false, self.inner.append(req)).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.track(false, self.inner.read(req)).await
    }
}

#[async_trait]
impl Inbox for Tracked<MemoryInbox> {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        let waits = req.wait_ms.is_some_and(|ms| ms > 0);
        self.track(waits, self.inner.pull(req)).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.track(false, self.inner.ack(req)).await
    }
}

/// One scenario's world, its executors made on first use.
struct Stage<'a> {
    scenario: &'a Scenario,
    world: Arc<World>,
    log_store: Arc<MemoryLogStore>,
    inbox: Arc<MemoryInbox>,
    lease: Arc<ScenarioLease>,
    decisions: Arc<Mutex<VecDeque<Decision>>>,
    taken: Arc<AtomicU64>,
    executors: HashMap<String, Arc<Executor>>,
    /// Each `run` step's result, once it returns, in step order.
    runs: Vec<watch::Receiver<Option<Value>>>,
    latest: HashMap<String, watch::Receiver<Option<Value>>>,
}

impl<'a> Stage<'a> {
    fn new(scenario: &'a Scenario) -> Result<Self, String> {
        let world = Arc::new(World::default());
        let scripts = (scenario.calls.iter()).map(|(intent_id, scripts)| {
            let scripts = match scripts {
                Scripts::One(script) => vec![script.clone()],
                Scripts::Each(scripts) => scripts.clone(),
            };
            (intent_id.clone(), VecDeque::from(scripts))
        });
        *world.scripts.lock().unwrap() = scripts.collect();
        let leases = (scenario.log.iter()).map(|entry| {
            (entry.actor["lease"].as_u64())
                .ok_or_else(|| format!("start seq {}: lease {}", entry.seq, entry.actor["lease"]))
        });
        let last = leases.collect::<Result<Vec<_>, _>>()?.into_iter().max();
        let lease = ScenarioLease {
            world: world.clone(),
            state: Mutex::new(LeaseState {
                last: last.unwrap_or(0),
                holder: None,
                holders: HashMap::new(),
            }),
        };
        let decisions = scenario.director.decisions.iter().map(|d| Decision {
            cause: d.cause.clone(),
            state: d.state.clone(),
            commands: d.commands.clone(),
            throws: d.throws.clone(),
        });
        Ok(Self {
            scenario,
            world,
            log_store: Arc::default(),
            inbox: Arc::default(),
            lease: Arc::new(lease),
            decisions: Arc::new(Mutex::new(decisions.collect())),
            taken: Arc::default(),
            executors: HashMap::new(),
            runs: Vec::new(),
            latest: HashMap::new(),
        })
    }

    /// The event a starting entry stands for, `seq` and all.
    fn event(&self, entry: &Entry) -> Value {
        let mut event = json!({
            "v": 1, "runId": RUN_ID, "id": format!("e{}", entry.seq), "at": self.scenario.clock,
            "actor": entry.actor, "kind": entry.kind, "data": entry.data,
        });
        if let Some(cause) = entry.cause {
            event["causationId"] = json!(format!("e{cause}"));
        }
        event
    }

    /// Appends the starting log, each event checked as one a node or an
    /// executor could have written.
    async fn begin(&self) -> Result<(), String> {
        let mut state = RunState::default();
        for entry in &self.scenario.log {
            let mut event = self.event(entry);
            let start = format!("start seq {}", entry.seq);
            event["seq"] = json!(entry.seq);
            let logged = parse_event(event.clone()).map_err(|e| format!("{start}: {e}"))?;
            validate_transition(&state, &logged).map_err(|e| format!("{start}: {e}"))?;
            reduce(&mut state, &logged);
            event.as_object_mut().unwrap().remove("seq");
            let request = AppendRequest {
                run_id: Id::new(RUN_ID).unwrap(),
                expected_seq: Some(entry.seq - 1),
                lease: logged.actor.lease,
                events: vec![parse_new_event(event).map_err(|e| format!("{start}: {e}"))?],
            };
            match self.log_store.append(request).await {
                Ok(AppendResult::Ok { .. }) => {}
                other => return Err(format!("{start}: {other:?}")),
            }
        }
        Ok(())
    }

    fn executor(&mut self, name: &str) -> Result<Arc<Executor>, String> {
        if let Some(executor) = self.executors.get(name) {
            return Ok(executor.clone());
        }
        let spec = (self.scenario.executors.get(name))
            .ok_or_else(|| format!("a step names executor {name}, which executors does not"))?;
        let executor_id = Name::new(name).map_err(|e| format!("executor {name:?}: {e}"))?;
        let world = &self.world;
        let log_store = Tracked {
            inner: self.log_store.clone(),
            world: world.clone(),
        };
        let inbox = Tracked {
            inner: self.inbox.clone(),
            world: world.clone(),
        };
        let mut options = ExecutorOptions::new(
            executor_id,
            Arc::new(log_store),
            self.lease.clone(),
            Arc::new(inbox),
        );
        for port in ports(spec.ports.as_deref()) {
            let adapter = ScriptedPort {
                world: world.clone(),
                executor: name.to_string(),
            };
            options.driven = options.driven.with(port, Arc::new(adapter));
        }
        let script = &self.scenario.director;
        if spec.resolves != Some(false) {
            let director = ScriptedDirector {
                reference: script.reference.clone(),
                hash: spec.hash.clone().unwrap_or_else(|| script.hash.clone()),
                decisions: self.decisions.clone(),
                taken: self.taken.clone(),
                world: world.clone(),
            };
            options.directors = Directors::new(vec![Arc::new(director)]);
        }
        let clock = self.scenario.clock.clone();
        options.clock = Arc::new(move || clock.clone());
        options.fail_unresolved = spec.fail_unresolved == Some(true);
        options.lease_ttl_ms = self.scenario.lease_ttl_ms.unwrap_or(TTL_MS);
        let executor = Arc::new(Executor::new(options));
        self.executors.insert(name.to_string(), executor.clone());
        Ok(executor)
    }

    /// Performs a step; one that cannot be is a problem, and ends the steps.
    async fn perform(&mut self, step: &Step) -> Result<(), String> {
        match step {
            Step::Run { run, .. } => {
                let executor = self.executor(run)?;
                let (done, result) = watch::channel(None);
                tokio::spawn(async move {
                    let returned = executor.run(&Id::new(RUN_ID).unwrap()).await;
                    let _ = done.send(Some(returned.map_or_else(
                        |_| json!("rejects"),
                        |result: RunResult| serde_json::to_value(result).unwrap(),
                    )));
                });
                self.runs.push(result.clone());
                self.latest.insert(run.clone(), result);
            }
            Step::Push { push } => {
                let input = NewInput::new(push.clone())
                    .map_err(|error| format!("a push was refused: {error}"))?;
                self.inbox.push(&Id::new(RUN_ID).unwrap(), input);
            }
            Step::Answer { answer } => self.world.answer(answer),
            Step::Expire { .. } => self.lease.expire(),
            Step::Await { wait } => {
                let mut result = (self.latest.get(wait).cloned())
                    .ok_or_else(|| format!("await {wait}, which no run step ran"))?;
                returned(&mut result).await?;
            }
            Step::Stop { stop } => self.executor(stop)?.stop().await,
        }
        Ok(())
    }
}

/// Waits for a run to return.
async fn returned(result: &mut watch::Receiver<Option<Value>>) -> Result<Value, String> {
    match tokio::time::timeout(PATIENCE, result.wait_for(Option::is_some)).await {
        Err(_) => Err(format!("a run did not return within {PATIENCE:?}")),
        Ok(Err(_)) => Err("a run panicked".into()),
        Ok(Ok(returned)) => Ok(returned.clone().unwrap_or_default()),
    }
}

/// The ports an executor is given: those named, or every one.
fn ports(named: Option<&[String]>) -> Vec<&'static str> {
    let mut ports: Vec<&'static str> = Op::ALL.iter().map(|op| op.port()).collect();
    ports.dedup();
    ports.retain(|port| named.is_none_or(|named| named.iter().any(|n| n == port)));
    ports
}

/// The first entry of `actual` that is not `expected`'s.
fn first(what: &str, actual: &[Value], expected: &[Value]) -> Option<String> {
    let length = actual.len().max(expected.len());
    let null = Value::Null;
    (0..length).find_map(|i| {
        let (got, want) = (
            actual.get(i).unwrap_or(&null),
            expected.get(i).unwrap_or(&null),
        );
        (!matches(got, want, false))
            .then(|| format!("{what} {}: expected {want}, got {got}", i + 1))
    })
}

/// Runs `scenario` on this crate's executor: the run's whole log when
/// everything holds, else every way it strayed.
pub async fn run(scenario: &Scenario) -> Result<Vec<Event>, String> {
    let mut stage = Stage::new(scenario)?;
    stage.begin().await?;
    let mut failed = None;
    for step in &scenario.steps {
        let performed = stage.perform(step).await;
        if let Err(problem) = performed.and(stage.world.settle().await) {
            failed = Some(problem);
            break;
        }
    }
    for executor in stage.executors.values() {
        executor.stop().await;
    }
    let events = (stage.log_store.read(ReadRequest {
        run_id: Id::new(RUN_ID).unwrap(),
        from_seq: None,
        limit: None,
    }))
    .await
    .map_err(|error| format!("the log could not be read: {error}"))?;
    let mut problems = std::mem::take(&mut *stage.world.problems.lock().unwrap());
    problems.extend(failed);
    let left = stage.decisions.lock().unwrap().len();
    if left > 0 {
        problems.push(format!("{left} decisions never asked for"));
    }
    let seq_of: HashMap<&str, u64> = events.iter().map(|e| (e.id.as_str(), e.seq)).collect();
    let log: Vec<Value> = (events.iter().skip(scenario.log.len()))
        .map(|event| entry_of(event, &seq_of, &scenario.clock, &mut problems))
        .collect();
    let mut results = Vec::new();
    for result in &mut stage.runs {
        match returned(result).await {
            Ok(result) => results.push(result),
            Err(problem) => problems.push(problem),
        }
    }
    let expected_results: Vec<Value> = (scenario.steps.iter())
        .filter_map(|step| match step {
            Step::Run { result, .. } => Some(result.clone()),
            _ => None,
        })
        .collect();
    problems.extend(first("run", &results, &expected_results));
    problems.extend(first("event", &log, &scenario.expect.log));
    let expect = &scenario.expect;
    if let Some(expected) = &expect.calls {
        let calls: Vec<Value> = (stage.world.calls.lock().unwrap().iter().enumerate())
            .map(|(i, call)| named_fields(call.json(), expected.get(i)))
            .collect();
        problems.extend(first("call", &calls, expected));
    }
    if let Some(expected) = &expect.releases {
        let releases = stage.world.releases.lock().unwrap().clone();
        problems.extend(first("release", &releases, expected));
    }
    if let Some(expected) = &expect.inbox {
        let pull = PullRequest {
            run_id: Id::new(RUN_ID).unwrap(),
            max: 1_000,
            wait_ms: None,
        };
        let queued = stage.inbox.pull(pull).await.unwrap_or_default();
        let queued: Vec<Value> = queued.iter().map(|input| json!(input.input_id())).collect();
        let expected: Vec<Value> = expected.iter().map(|id| json!(id)).collect();
        problems.extend(first("queued input", &queued, &expected));
    }
    if problems.is_empty() {
        Ok(events)
    } else {
        Err(problems.join("; "))
    }
}

/// A call compared on the fields its expected entry names, every field
/// when there is none.
fn named_fields(call: Value, expected: Option<&Value>) -> Value {
    let Value::Object(call) = call else {
        unreachable!("a call is an object")
    };
    let Some(Value::Object(expected)) = expected else {
        return Value::Object(call);
    };
    let named: Map<String, Value> = (call.into_iter())
        .filter(|(key, _)| expected.contains_key(key))
        .collect();
    Value::Object(named)
}

/// An appended event as a scenario writes it, once the fields filled by
/// rule are checked.
fn entry_of(
    event: &Event,
    seq_of: &HashMap<&str, u64>,
    clock: &IsoTime,
    problems: &mut Vec<String>,
) -> Value {
    let at = format!("seq {}", event.seq);
    if event.v != 1 {
        problems.push(format!("{at}: v {}", event.v));
    }
    if event.run_id.as_str() != RUN_ID {
        problems.push(format!("{at}: run {}", event.run_id));
    }
    if event.at != *clock {
        problems.push(format!("{at}: at {}, not the clock's", event.at));
    }
    let wire = serde_json::to_value(event).unwrap();
    let mut entry = json!({ "seq": event.seq, "kind": wire["kind"], "actor": wire["actor"], "data": wire["data"] });
    if let Some(causation_id) = &event.causation_id {
        match seq_of.get(causation_id.as_str()) {
            Some(cause) => entry["cause"] = json!(cause),
            None => problems.push(format!("{at}: causationId {causation_id} names no event")),
        }
    }
    entry
}
