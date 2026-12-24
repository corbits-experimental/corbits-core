//! What the shared scenarios do not ask: runs that are dropped, code that
//! panics, stores that never answer or answer wrongly, records too long to
//! write, and what is kept between runs.

use std::num::NonZeroU64;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use async_trait::async_trait;
use serde_json::{json, Value};

use super::*;
use crate::blobs::spill::spill;
use crate::blobs::store::{BlobBody, BlobPart, Deleting, MemoryBlobs, PutError, PutResult};
use crate::director::{Cause, Command, Director, DirectorError};
use crate::event::shapes::ToolCall;
use crate::event::{Event, Failure, Issued, NewInput, Op};
use crate::modules::{tests::notes, Module, ModuleError, ModuleEvent, ModuleSpec, Shape};
use crate::node::drive::Node;
use crate::node::duties::StartDuty;
use crate::node::start::StartResult;
use crate::ports::driven::{DrivenPort, ModuleAdapter, PortContext};
use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use crate::ports::node::NodeInbox;
use crate::ports::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, NodeLog, PortCall,
    PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest, RenewResult,
    WaitingRequest,
};
use crate::state::{RunState, RunStatus};
use crate::time::iso_ms;

const TTL: Duration = Duration::from_secs(10);

/// Calls the tool `at` names once and completes on its answer.
struct Asks(&'static str);

impl Director for Asks {
    fn director_ref(&self) -> &'static str {
        "asks"
    }

    fn hash(&self) -> &'static str {
        "1"
    }

    fn decide(&self, _: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        if self.0 == "long" {
            return Err("x".repeat(300_000).into());
        }
        assert!(self.0 != "panic", "a bug in the director");
        Ok(match cause {
            Cause::Started { .. } => {
                let call = json!({ "id": "c", "name": self.0, "arguments": {} });
                let call: ToolCall = serde_json::from_value(call).unwrap();
                let input = json!({ "call": call, "grants": [] });
                vec![Command::Issue {
                    input: Issued::ToolsRun(serde_json::from_value(input).unwrap()),
                    intent_id: None,
                }]
            }
            _ => vec![Command::Complete { output: None }],
        })
    }
}

/// Carries a module, whose event `appends` gives it once, and waits.
struct Carries {
    modules: Vec<Arc<dyn Module>>,
    appends: Option<Value>,
}

impl Carries {
    fn notes(appends: Option<Value>) -> Arc<dyn Director> {
        let modules: Vec<Arc<dyn Module>> = vec![Arc::new(notes())];
        Arc::new(Self { modules, appends })
    }
}

impl Director for Carries {
    fn director_ref(&self) -> &'static str {
        "asks"
    }

    fn hash(&self) -> &'static str {
        "1"
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.modules
    }

    fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
        let append = |data: &Value| Command::ModuleEvent {
            module: "notes".into(),
            name: "kept".into(),
            data: data.clone(),
        };
        Ok(self.appends.iter().map(append).collect())
    }
}

/// Waits for an input, and completes on a signal.
struct Rests(Vec<Arc<dyn Module>>);

impl Director for Rests {
    fn director_ref(&self) -> &'static str {
        "asks"
    }

    fn hash(&self) -> &'static str {
        "1"
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.0
    }

    fn decide(&self, _: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        Ok(match &*cause.kind() {
            "input.signal" => vec![Command::Complete { output: None }],
            _ => Vec::new(),
        })
    }
}

/// Keeps the last number it was given, but for an unlucky one.
struct Counter(ModuleSpec);

impl Counter {
    fn new() -> Self {
        let schema = json!({ "type": "object", "properties": { "n": { "type": "number" } } });
        let shape: Shape = serde_json::from_value(schema).unwrap();
        Self(
            ModuleSpec::builder("counter")
                .input("go", shape)
                .build()
                .unwrap(),
        )
    }
}

impl Module for Counter {
    fn spec(&self) -> &ModuleSpec {
        &self.0
    }

    fn init(&self) -> Result<Value, ModuleError> {
        Ok(json!(0))
    }

    fn reduce(&self, _: Value, event: ModuleEvent, _: &RunState) -> Result<Value, ModuleError> {
        let ModuleEvent::Input { data, .. } = event else {
            unreachable!("it takes inputs alone")
        };
        let n = data["n"].clone();
        assert!(n != 13, "unlucky");
        Ok(n)
    }
}

/// Tools that answer late, wrongly, panic, or wait for their signal.
struct Tools;

#[async_trait]
impl DrivenPort for Tools {
    async fn call(&self, _: Op, input: Value, context: PortContext) -> Result<Value, Failure> {
        let signal = &context.signal;
        let output = json!({ "result": { "callId": "c", "content": "done" } });
        match input["call"]["name"].as_str().unwrap() {
            "panics" => panic!("at once"),
            "panics-later" => {
                tokio::time::sleep(Duration::from_millis(1)).await;
                panic!("later")
            }
            "slow" => {
                tokio::select! {
                    () = signal.cancelled() => {}
                    () = tokio::time::sleep(Duration::from_secs(3600)) => {}
                }
            }
            "outlasts" => tokio::time::sleep(Duration::from_secs(5)).await,
            "wide" => return Ok(json!({ "k".repeat(300_000): 1 })),
            "hands-late" => {
                signal.cancelled().await;
                tokio::time::sleep(Duration::from_secs(1)).await;
                context.bytes.hand(vec![1, 2, 3], "image/png");
            }
            _ => tokio::time::sleep(Duration::from_millis(100)).await,
        }
        Ok(output)
    }
}

#[async_trait]
impl ModuleAdapter for Tools {
    fn serves(&self, _: &str) -> bool {
        true
    }

    async fn call(&self, op: &str, _: Value, _: PortContext) -> Result<Value, Failure> {
        unreachable!("no test calls {op}")
    }
}

/// A lease store that answers late, fails or never answers when told.
struct Leases {
    held: Arc<MemoryLease>,
    /// A lease is granted a second before its taker hears of it.
    grants_late: AtomicBool,
    release_fails: AtomicBool,
    release_hangs: AtomicBool,
    /// A release is made, and its answer never comes.
    release_unanswered: AtomicBool,
    renew_hangs: AtomicBool,
}

#[async_trait]
impl Lease for Leases {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        let granted = self.held.acquire(req).await;
        if self.grants_late.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        granted
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        if self.renew_hangs.load(Ordering::Relaxed) {
            std::future::pending::<()>().await;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
        self.held.renew(req).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        if self.release_hangs.load(Ordering::Relaxed) {
            std::future::pending::<()>().await;
        }
        if self.release_fails.load(Ordering::Relaxed) {
            return Err(PortError::new("unreachable"));
        }
        let released = self.held.release(req).await;
        if self.release_unanswered.load(Ordering::Relaxed) {
            std::future::pending::<()>().await;
        }
        released
    }
}

/// A log store that notes where each read starts, and goes wrong when told.
#[derive(Default)]
struct Logs {
    held: Arc<MemoryLogStore>,
    reads: Mutex<Vec<u64>>,
    /// It answers another run's events.
    mixes_runs: AtomicBool,
    /// It answers none of the events a read asks for but the last.
    skips: AtomicBool,
    /// Another executor appended before the fence, and no read after it is
    /// answered.
    hangs_fenced: AtomicBool,
    hangs: AtomicBool,
}

impl Logs {
    fn read_from(&self) -> Vec<u64> {
        std::mem::take(&mut self.reads.lock().unwrap())
    }
}

#[async_trait]
impl LogStore for Logs {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let fences = req.events.is_empty();
        let appended = self.held.append(req).await?;
        Ok(match appended {
            AppendResult::Ok { head, owed }
                if fences && self.hangs_fenced.load(Ordering::Relaxed) =>
            {
                self.hangs.store(true, Ordering::Relaxed);
                AppendResult::Ok {
                    head: head + 1,
                    owed,
                }
            }
            appended => appended,
        })
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        if self.hangs.load(Ordering::Relaxed) {
            std::future::pending::<()>().await;
        }
        self.reads
            .lock()
            .unwrap()
            .push(req.from_seq.map_or(1, NonZeroU64::get));
        let mut events = self.held.read(req).await?;
        if self.mixes_runs.load(Ordering::Relaxed) {
            for event in &mut events {
                event.event.run_id = Id::new("run-2").unwrap();
            }
        }
        if self.skips.load(Ordering::Relaxed) {
            events.drain(..events.len() - 1);
        }
        Ok(events)
    }
}

/// An inbox that notes how long each pull may wait, and waits in the
/// runtime's time.
#[derive(Default)]
struct Queue {
    held: MemoryInbox,
    waits: Mutex<Vec<Option<u64>>>,
}

#[async_trait]
impl Inbox for Queue {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.waits.lock().unwrap().push(req.wait_ms);
        let until = tokio::time::Instant::now() + Duration::from_millis(req.wait_ms.unwrap_or(0));
        let now = PullRequest {
            wait_ms: None,
            ..req
        };
        loop {
            let pulled = self.held.pull(now.clone()).await?;
            if !pulled.is_empty() || tokio::time::Instant::now() >= until {
                return Ok(pulled);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.held.ack(req).await
    }
}

/// Blobs whose first reads fail.
struct Unreachable {
    held: MemoryBlobs,
    fails: AtomicU64,
}

#[async_trait]
impl BlobStore for Unreachable {
    async fn put(&self, run: &Id, size: Option<u64>, bytes: &[u8]) -> Result<PutResult, PutError> {
        self.held.put(run, size, bytes).await
    }

    async fn get(&self, run: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        let less = |left: u64| left.checked_sub(1);
        if (self
            .fails
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, less))
        .is_ok()
        {
            return Err(PortError::new("unreachable"));
        }
        self.held.get(run, blob, part).await
    }

    async fn stat(&self, run: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        self.held.stat(run, blobs).await
    }

    async fn delete(&self, run: &Id, what: &Deleting) -> PortCall<()> {
        self.held.delete(run, what).await
    }

    async fn close(&self, run: &Id) -> PortCall<()> {
        self.held.close(run).await
    }
}

/// A clock that moves with the runtime's, so a lease runs out in a test's
/// own time.
fn paused_clock() -> Clock {
    let start = tokio::time::Instant::now();
    Arc::new(move || iso_ms(i64::try_from(start.elapsed().as_millis()).unwrap()))
}

struct World {
    log: Arc<Logs>,
    lease: Arc<Leases>,
    inbox: Arc<Queue>,
    run_id: Id,
}

impl World {
    /// A run of `asks`, started and not yet taken up.
    async fn new() -> Self {
        let world = Self {
            log: Arc::default(),
            lease: Arc::new(Leases {
                held: Arc::new(MemoryLease::new(paused_clock())),
                grants_late: AtomicBool::default(),
                release_fails: AtomicBool::default(),
                release_hangs: AtomicBool::default(),
                release_unanswered: AtomicBool::default(),
                renew_hangs: AtomicBool::default(),
            }),
            inbox: Arc::default(),
            run_id: Id::new("run-1").unwrap(),
        };
        // The node's lease is the memory store itself: `Leases` is what the
        // executor meets.
        let lease = world.lease.held.clone();
        let name = Name::new("node").unwrap();
        let log = world.log.held.clone();
        let node = Node::new(name, log, lease, Arc::new(MemoryInbox::default()), None);
        let started = json!({ "directorRef": "asks", "trigger": { "type": "t", "payload": 1 } });
        let duty = StartDuty {
            run_id: world.run_id.clone(),
            started: serde_json::from_value(started).unwrap(),
        };
        let started = node.start_duty(&duty, &CancellationToken::new()).await;
        assert_eq!(started.unwrap(), StartResult::Started);
        world
    }

    fn executor(&self, name: &str, director: &'static str) -> Executor {
        self.executor_of(name, Arc::new(Asks(director)))
    }

    fn executor_of(&self, name: &str, director: Arc<dyn Director>) -> Executor {
        Executor::new(self.options(name, director))
    }

    /// An executor of a run that waits for its inputs.
    fn resting(&self) -> Executor {
        Executor::new(self.options("a", Arc::new(Rests(Vec::new()))))
    }

    fn resting_elsewhere(&self) -> Executor {
        Executor::new(self.options("b", Arc::new(Rests(Vec::new()))))
    }

    fn options(&self, name: &str, director: Arc<dyn Director>) -> ExecutorOptions {
        let mut options = ExecutorOptions::new(
            Name::new(name).unwrap(),
            self.log.clone(),
            self.lease.clone(),
            self.inbox.clone(),
        );
        options.lease_ttl = TTL;
        options.driven = DrivenPorts::default().with("tools", Arc::new(Tools));
        let adapter: Arc<dyn ModuleAdapter> = Arc::new(Tools);
        options.modules.insert("notes".into(), adapter);
        options.directors = Arc::new(Directors::new(vec![director]).unwrap());
        options
    }

    async fn push(&self, kind: &str, data: &Value) {
        self.push_whole(&json!({ "kind": kind, "data": data }))
            .await;
    }

    async fn push_whole(&self, input: &Value) {
        let input = NewInput::new(input.clone()).unwrap();
        let pushed = self.inbox.held.push(&self.run_id, input, None).await;
        pushed.unwrap().unwrap();
    }

    async fn signal(&self) {
        let data = json!({ "inputId": "in", "signalName": "n", "signalId": "s", "payload": 1 });
        self.push("input.signal", &data).await;
    }

    /// Puts the log back to its first events.
    async fn cut_to(&self, head: usize) {
        let mut events = self.events().await;
        events.truncate(head);
        self.log.held.delete(&self.run_id).await.unwrap();
        let append = AppendRequest {
            run_id: self.run_id.clone(),
            expected_seq: Some(0),
            lease: 1,
            events: events.into_iter().map(|event| event.event).collect(),
        };
        let put_back = self.log.held.append(append).await.unwrap();
        assert!(matches!(put_back, AppendResult::Ok { .. }));
    }

    async fn events(&self) -> Vec<Event> {
        let read = ReadRequest::new(self.run_id.clone());
        self.log.held.read(read).await.unwrap()
    }

    /// The error of the log's last event of this kind.
    async fn error_of(&self, kind: &str) -> Value {
        let events = self.events().await;
        let last = events.iter().rfind(|event| event.payload.kind() == kind);
        let event = serde_json::to_value(last.expect(kind)).unwrap();
        let data = &event["data"];
        let at = if data["error"].is_null() {
            &data["result"]["error"]
        } else {
            &data["error"]
        };
        at.clone()
    }
}

async fn status(executor: &Executor, world: &World) -> RunOutcome {
    executor.run(&world.run_id).await.unwrap().status
}

#[tokio::test(start_paused = true)]
async fn a_dropped_run_holds_its_lease_no_longer_than_its_time() {
    let world = World::new().await;
    let (first, second) = (world.executor("a", "slow"), world.executor("b", "quick"));
    let run = first.run(&world.run_id);
    let dropped = tokio::time::timeout(Duration::from_secs(1), run).await;
    assert!(dropped.is_err());
    assert_eq!(status(&second, &world).await, RunOutcome::Busy);
    tokio::time::sleep(TTL).await;
    assert_eq!(
        status(&second, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
}

#[tokio::test(start_paused = true)]
async fn a_dropped_run_is_taken_up_at_once_by_its_own_executor() {
    let world = World::new().await;
    let executor = world.executor("a", "slow");
    let run = executor.run(&world.run_id);
    let dropped = tokio::time::timeout(Duration::from_secs(1), run).await;
    assert!(dropped.is_err());
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
    assert_eq!(
        world.error_of("outcome.tools.run").await["code"],
        "interrupted"
    );
}

#[tokio::test(start_paused = true)]
async fn a_port_that_panics_fails_its_call_and_not_the_run() {
    for (tool, says) in [("panics", "at once"), ("panics-later", "later")] {
        let world = World::new().await;
        let executor = world.executor("a", tool);
        assert_eq!(
            status(&executor, &world).await,
            RunOutcome::Done(RunStatus::Completed)
        );
        let error = world.error_of("outcome.tools.run").await;
        assert_eq!(error["code"], "port-error");
        assert_eq!(error["message"], format!("panicked: {says}"));
    }
}

#[tokio::test(start_paused = true)]
async fn a_director_that_panics_fails_its_run() {
    let world = World::new().await;
    let executor = world.executor("a", "panic");
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Failed)
    );
    let error = world.error_of("run.failed").await;
    assert_eq!(error["code"], "director-error");
    let message = error["message"].as_str().unwrap();
    assert!(message.ends_with("a bug in the director"), "{message}");
}

#[tokio::test(start_paused = true)]
async fn an_error_longer_than_an_event_still_fails_the_run() {
    let world = World::new().await;
    let executor = world.executor("a", "long");
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Failed)
    );
    let error = world.error_of("run.failed").await;
    assert!(error["message"].as_str().unwrap().ends_with("bytes, cut)"));
}

/// A value no event has room for, of a type no field of `notes` takes.
fn oversized() -> Value {
    json!({ "text": ["\\".repeat(200_000)] })
}

#[tokio::test(start_paused = true)]
async fn a_module_input_of_a_wrong_shape_is_refused_however_large() {
    let world = World::new().await;
    let data = json!({ "inputId": "notes:1", "data": oversized() });
    let input = NewInput::new(json!({ "kind": "input.notes:note", "data": data })).unwrap();
    let pushed = world.inbox.held.push(&world.run_id, input, None).await;
    pushed.unwrap().unwrap();
    let executor = world.executor_of("a", Carries::notes(None));
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let events = serde_json::to_value(world.events().await).unwrap();
    let refused = |event: &&Value| event["kind"] == "input.refused";
    let refused = events.as_array().unwrap().iter().find(refused).unwrap();
    let message = refused["data"]["message"].as_str().unwrap();
    assert!(
        message.contains("text must be a string (was ["),
        "{message}"
    );
    let waiting = WaitingRequest {
        run_id: Some(world.run_id.clone()),
        limit: NonZeroU64::MIN,
    };
    assert!(world.inbox.held.waiting(waiting).await.unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_module_event_of_a_wrong_shape_fails_its_run_however_large() {
    let world = World::new().await;
    let executor = world.executor_of("a", Carries::notes(Some(oversized())));
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Failed)
    );
    assert_eq!(
        world.error_of("run.failed").await["code"],
        "invalid-commands"
    );
}

#[tokio::test(start_paused = true)]
async fn one_of_two_runs_at_once_renews_a_kept_lease() {
    let world = World::new().await;
    let executor = world.executor("a", "slow");
    world.lease.release_fails.store(true, Ordering::Relaxed);
    let run = executor.run(&world.run_id);
    assert!(tokio::time::timeout(Duration::from_secs(1), run)
        .await
        .is_err());
    world.lease.release_fails.store(false, Ordering::Relaxed);
    let both = tokio::join!(status(&executor, &world), status(&executor, &world));
    assert_eq!(
        both,
        (RunOutcome::Done(RunStatus::Completed), RunOutcome::Busy)
    );
}

#[tokio::test(start_paused = true)]
async fn a_release_that_is_never_answered_ends_with_the_lease() {
    let world = World::new().await;
    let executor = world.executor("a", "quick");
    world.lease.release_hangs.store(true, Ordering::Relaxed);
    let before = tokio::time::Instant::now();
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
    executor.stop().await;
    assert!(before.elapsed() <= TTL);
}

#[tokio::test(start_paused = true)]
async fn a_lease_never_renewed_is_let_go_when_it_runs_out() {
    let world = World::new().await;
    let executor = world.executor("a", "slow");
    world.lease.renew_hangs.store(true, Ordering::Relaxed);
    let before = tokio::time::Instant::now();
    assert_eq!(status(&executor, &world).await, RunOutcome::Lost);
    assert_eq!(before.elapsed().as_secs(), TTL.as_secs());
}

#[test]
fn no_two_executors_mint_an_id() {
    let mint = |ids: &Ids| (ids(), ids());
    let (one, other) = (mint(&unique_ids()), mint(&unique_ids()));
    assert!(one.0 != one.1 && one.0 != other.0);
}

#[tokio::test(start_paused = true)]
async fn an_answer_with_an_endless_key_is_still_recorded() {
    let world = World::new().await;
    let executor = world.executor("a", "wide");
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
    let error = world.error_of("outcome.tools.run").await;
    assert_eq!(error["code"], "invalid-output");
    assert!(error["message"].as_str().unwrap().ends_with("bytes, cut)"));
}

#[tokio::test(start_paused = true)]
async fn an_input_whose_refusal_quotes_all_of_it_is_still_refused() {
    let world = World::new().await;
    let counter: Arc<dyn Module> = Arc::new(Counter::new());
    let executor = Executor::new(world.options("a", Arc::new(Rests(vec![counter]))));
    let data = json!({ "inputId": "counter:1", "data": { "n": "\"".repeat(100_000) } });
    world.push("input.counter:go", &data).await;
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let refused = serde_json::to_value(world.events().await.last()).unwrap();
    assert_eq!(refused["kind"], "input.refused");
    assert!(refused.to_string().contains("bytes, cut)"));
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
}

#[tokio::test(start_paused = true)]
async fn a_module_that_panics_is_an_error_that_says_so() {
    let world = World::new().await;
    let counter: Arc<dyn Module> = Arc::new(Counter::new());
    let executor = Executor::new(world.options("a", Arc::new(Rests(vec![counter]))));
    let data = json!({ "inputId": "counter:1", "data": { "n": 13 } });
    world.push("input.counter:go", &data).await;
    let error = executor.run(&world.run_id).await.unwrap_err();
    assert!(
        matches!(error, ExecutorError::Module { seq: 3, .. }),
        "{error}"
    );
    let source = error.source().unwrap().to_string();
    assert!(source.contains("unlucky"), "{source}");
}

#[tokio::test(start_paused = true)]
async fn a_log_that_is_not_the_runs_is_never_folded() {
    let world = World::new().await;
    let executor = world.resting();
    world.log.mixes_runs.store(true, Ordering::Relaxed);
    let error = executor.run(&world.run_id).await.unwrap_err();
    assert!(
        matches!(error, ExecutorError::WrongLog { seq: 1, .. }),
        "{error}"
    );
    world.log.mixes_runs.store(false, Ordering::Relaxed);
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);

    world.log.skips.store(true, Ordering::Relaxed);
    let cold = world.resting();
    let error = cold.run(&world.run_id).await.unwrap_err();
    assert!(
        matches!(error, ExecutorError::WrongLog { seq: 1, .. }),
        "{error}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_run_with_nothing_new_is_neither_folded_nor_copied() {
    let world = World::new().await;
    let executor = world.resting();
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let before = executor.states.get(&world.run_id).state;
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let after = executor.states.get(&world.run_id).state;
    assert!(before.head > 0 && Arc::ptr_eq(&before, &after));
}

#[tokio::test(start_paused = true)]
async fn a_cold_log_is_read_once_whatever_its_director_carries() {
    let world = World::new().await;
    let counter: Arc<dyn Module> = Arc::new(Counter::new());
    let executor = Executor::new(world.options("a", Arc::new(Rests(vec![counter]))));
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    assert_eq!(world.log.read_from(), [1]);
}

#[tokio::test(start_paused = true)]
async fn a_log_shorter_than_the_kept_state_is_read_from_its_start() {
    let world = World::new().await;
    let executor = world.resting();
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    world.cut_to(1).await;
    world.signal().await;
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
    world.cut_to(2).await;
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    // A run with no log is not leased, so who holds its lease is not asked.
    let holds = AcquireRequest {
        run_id: world.run_id.clone(),
        executor_id: Name::new("other").unwrap(),
        ttl_ms: NonZeroU64::new(60_000).unwrap(),
    };
    world.lease.held.acquire(holds).await.unwrap();
    world.log.held.delete(&world.run_id).await.unwrap();
    let gone = executor.run(&world.run_id).await.unwrap();
    assert_eq!((gone.status, gone.head), (RunOutcome::Idle, 0));
}

#[tokio::test(start_paused = true)]
async fn the_states_kept_are_no_more_than_asked() {
    let world = World::new().await;
    let mut options = world.options("a", Arc::new(Rests(Vec::new())));
    options.kept_runs = 0;
    let keeps_none = Executor::new(options);
    assert_eq!(status(&keeps_none, &world).await, RunOutcome::Idle);
    world.log.read_from();
    assert_eq!(status(&keeps_none, &world).await, RunOutcome::Idle);
    assert_eq!(world.log.read_from(), [1]);
}

#[tokio::test(start_paused = true)]
async fn a_forgotten_run_is_read_from_its_start() {
    let world = World::new().await;
    let executor = world.resting();
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    world.log.read_from();
    executor.forget(&world.run_id);
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    assert_eq!(world.log.read_from(), [1]);
}

#[tokio::test(start_paused = true)]
async fn a_lease_lost_while_the_log_is_read_ends_the_run() {
    let world = World::new().await;
    let executor = world.resting();
    world.log.hangs_fenced.store(true, Ordering::Relaxed);
    world.lease.renew_hangs.store(true, Ordering::Relaxed);
    let run = tokio::time::timeout(TTL * 2, status(&executor, &world)).await;
    assert_eq!(run.unwrap(), RunOutcome::Lost);
}

#[tokio::test(start_paused = true)]
async fn a_call_halted_puts_no_bytes_into_the_run() {
    let world = World::new().await;
    let blobs = Arc::new(MemoryBlobs::default());
    let mut options = world.options("a", Arc::new(Asks("hands-late")));
    options.blobs = Some(blobs.clone());
    let executor = Executor::new(options);
    let stops = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        executor.stop().await;
    };
    let (ran, ()) = tokio::join!(status(&executor, &world), stops);
    assert_eq!(ran, RunOutcome::Lost);
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(blobs.count(&world.run_id), 0);
}

/// Seals once its signal says to stop.
struct SealsLate;

#[async_trait]
impl DrivenPort for SealsLate {
    async fn call(&self, _: Op, _: Value, context: PortContext) -> Result<Value, Failure> {
        context.signal.cancelled().await;
        let output = json!({ "envelope": "e", "envelopeHash": "h" });
        Ok(output)
    }
}

/// A state of the run, and an intent of it to seal a credential.
async fn seal_asked(world: &World) -> (RunState, Event) {
    let mut events = serde_json::to_value(world.events().await).unwrap();
    let mut intent = events[0].take();
    intent["seq"] = json!(2);
    intent["kind"] = json!("intent.secrets.seal");
    intent["data"] = json!({ "intentId": "i", "input": {
        "credentialId": "c", "version": "1", "recipientPublicKey": "k", "agent": "a",
    } });
    let state = crate::state::fold(&world.events().await, None);
    (state, crate::event::parse_event(intent).unwrap())
}

/// Breaks once its signal says to stop.
struct BreaksLate;

#[async_trait]
impl DrivenPort for BreaksLate {
    async fn call(&self, _: Op, _: Value, context: PortContext) -> Result<Value, Failure> {
        context.signal.cancelled().await;
        Err(PortError::new("the connection closed").into())
    }
}

#[tokio::test(start_paused = true)]
async fn a_port_that_breaks_as_its_run_ends_was_aborted() {
    let world = World::new().await;
    let (state, intent) = seal_asked(&world).await;
    let mut options = world.options("a", Arc::new(Rests(Vec::new())));
    options.driven = DrivenPorts::default().with("secrets", Arc::new(BreaksLate));
    let executor = Executor::new(options);
    let callers = call::Callers {
        options: &executor.options,
        envelopes: &executor.envelopes,
        modules: &[],
        tools: &[],
    };
    let (made, context) = callers.make(&intent, &state);
    let (signal, halt) = (CancellationToken::new(), CancellationToken::new());
    let called = call::call(intent, made, context, signal.clone(), halt);
    let ends = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        signal.cancel();
    };
    let (outcome, ()) = tokio::join!(called, ends);
    let error = json!({ "message": "the connection closed", "code": "aborted" });
    assert_eq!(outcome.data["result"]["error"], error);
}

#[tokio::test(start_paused = true)]
async fn an_envelope_sealed_for_a_halted_run_is_not_kept() {
    let world = World::new().await;
    let (state, intent) = seal_asked(&world).await;
    let kept_after = async |halted: bool| {
        let mut options = world.options("a", Arc::new(Rests(Vec::new())));
        options.driven = DrivenPorts::default().with("secrets", Arc::new(SealsLate));
        let executor = Executor::new(options);
        let callers = call::Callers {
            options: &executor.options,
            envelopes: &executor.envelopes,
            modules: &[],
            tools: &[],
        };
        let (made, context) = callers.make(&intent, &state);
        let (signal, halt) = (CancellationToken::new(), CancellationToken::new());
        let sealed = call::call(intent.clone(), made, context, signal.clone(), halt.clone());
        let stops = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if halted {
                halt.cancel();
            }
            signal.cancel();
        };
        tokio::join!(sealed, stops);
        let mut envelopes = executor.envelopes.lock().unwrap();
        envelopes.get(&"h".to_string()).is_some()
    };
    assert!(kept_after(false).await);
    assert!(!kept_after(true).await);
}

fn lingering(world: &World, linger: Duration) -> Executor {
    let mut options = world.options("a", Arc::new(Rests(Vec::new())));
    options.linger = linger;
    Executor::new(options)
}

#[tokio::test(start_paused = true)]
async fn a_run_at_rest_lingers_under_its_lease_and_then_lets_go() {
    let world = World::new().await;
    let executor = lingering(&world, TTL * 4);
    let before = tokio::time::Instant::now();
    let elsewhere = async {
        tokio::time::sleep(TTL * 3).await;
        status(&world.resting_elsewhere(), &world).await
    };
    let both = tokio::join!(status(&executor, &world), elsewhere);
    assert_eq!(both, (RunOutcome::Idle, RunOutcome::Busy));
    assert_eq!(before.elapsed().as_secs(), (TTL * 4).as_secs());
    let waits = world.inbox.waits.lock().unwrap().clone();
    let most = u64::try_from((TTL / 2).as_millis()).unwrap();
    assert_eq!(waits.iter().flatten().max(), Some(&most));
    assert_eq!(waits.last(), Some(&None));
    assert_eq!(
        status(&world.resting_elsewhere(), &world).await,
        RunOutcome::Idle
    );
}

#[tokio::test(start_paused = true)]
async fn an_input_that_comes_while_a_run_lingers_is_taken_at_once() {
    let world = World::new().await;
    let executor = lingering(&world, TTL * 4);
    let before = tokio::time::Instant::now();
    let sends = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        world.signal().await;
    };
    let (ran, ()) = tokio::join!(status(&executor, &world), sends);
    assert_eq!(ran, RunOutcome::Done(RunStatus::Completed));
    assert!(before.elapsed() < Duration::from_secs(2));
}

#[tokio::test(start_paused = true)]
async fn an_input_that_cannot_be_read_yet_aborts_no_call_in_flight() {
    let world = World::new().await;
    let blobs = Arc::new(Unreachable {
        held: MemoryBlobs::default(),
        fails: AtomicU64::new(1),
    });
    let mut options = world.options("a", Arc::new(Asks("outlasts")));
    options.blobs = Some(blobs.clone());
    let executor = Executor::new(options);
    let data = json!({
        "inputId": "in", "signalName": "n", "signalId": "s", "payload": "x".repeat(20_000),
    });
    let input = json!({ "kind": "input.signal", "data": data });
    let input = spill(&blobs.held, &world.run_id, &input, 16_384).await;
    let input = input.unwrap();
    world.push_whole(&input).await;
    assert_eq!(
        status(&executor, &world).await,
        RunOutcome::Done(RunStatus::Completed)
    );
    let events = serde_json::to_value(world.events().await).unwrap();
    let kinds: Vec<_> = (events.as_array().unwrap().iter())
        .map(|event| event["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds[3], "input.signal", "{kinds:?}");
    assert!(events[3]["blobs"].is_array());
}

#[tokio::test(start_paused = true)]
async fn an_input_that_leaves_its_refusal_little_room_is_still_refused() {
    let world = World::new().await;
    let kind = format!("input.{}:x", "m".repeat(5_000));
    let data = json!({ "inputId": "i".repeat(255_500), "data": 1 });
    world.push(&kind, &data).await;
    let executor = world.resting();
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let refused = serde_json::to_value(world.events().await.last()).unwrap();
    assert_eq!(refused["data"]["code"], "unknown-module");
}

#[tokio::test(start_paused = true)]
async fn a_pushed_input_of_no_inputs_kind_is_refused() {
    let world = World::new().await;
    let modules: Vec<Arc<dyn Module>> = vec![Arc::new(notes())];
    let executor = world.executor_of("a", Arc::new(Rests(modules)));
    let kinds = [
        "checkpoint",
        "notes:note",
        "notes:kept",
        "intent.notes:note",
        "outcome.notes:note",
    ];
    for kind in kinds {
        let data = json!({ "inputId": format!("notes:{kind}"), "data": { "text": "t" } });
        world.push(kind, &data).await;
    }
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
    let events = world.events().await;
    let refused = events.iter().rev().take(kinds.len());
    assert!({ refused }.all(|event| event.payload.kind() == "input.refused"));
}

#[tokio::test(start_paused = true)]
async fn a_run_asked_of_a_stopping_executor_is_refused_at_once() {
    let world = World::new().await;
    let executor = world.executor("a", "slow");
    world.lease.release_hangs.store(true, Ordering::Relaxed);
    let asks = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let late = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let before = tokio::time::Instant::now();
            let ran = executor.run(&world.run_id).await;
            assert!(matches!(ran, Err(ExecutorError::Stopped)));
            assert_eq!(before.elapsed(), Duration::ZERO);
        };
        tokio::join!(executor.stop(), late);
    };
    let (ran, ()) = tokio::join!(status(&executor, &world), asks);
    assert_eq!(ran, RunOutcome::Lost);
}

#[tokio::test(start_paused = true)]
async fn a_lease_granted_to_an_executor_that_stops_is_given_back() {
    let world = World::new().await;
    let executor = world.executor("a", "answers");
    world.lease.grants_late.store(true, Ordering::Relaxed);
    let stops = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        executor.stop().await;
    };
    let (ran, ()) = tokio::join!(executor.run(&world.run_id), stops);
    assert!(matches!(ran, Err(ExecutorError::Stopped)));
    let next = world.executor("b", "answers");
    let ran = status(&next, &world).await;
    assert_eq!(ran, RunOutcome::Done(RunStatus::Completed));
}

#[tokio::test(start_paused = true)]
async fn a_lease_of_any_length_is_taken_in_whole_milliseconds() {
    for ttl in [Duration::MAX, Duration::from_micros(20_900), Duration::ZERO] {
        let world = World::new().await;
        let mut options = world.options("a", Arc::new(Rests(Vec::new())));
        options.lease_ttl = ttl;
        let executor = Executor::new(options);
        if ttl > Duration::ZERO {
            assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
        }
        // The store is told no less than the executor counts on.
        assert_eq!(executor.options.lease_ttl.subsec_nanos() % 1_000_000, 0);
    }
}

#[tokio::test(start_paused = true)]
async fn an_older_lease_never_replaces_a_newer_one_kept() {
    let world = World::new().await;
    let executor = world.resting();
    world
        .lease
        .release_unanswered
        .store(true, Ordering::Relaxed);
    let short = |secs| Duration::from_secs(secs);
    let first = tokio::time::timeout(short(2), executor.run(&world.run_id));
    let second = async {
        tokio::time::sleep(short(1)).await;
        world
            .lease
            .release_unanswered
            .store(false, Ordering::Relaxed);
        world.lease.release_fails.store(true, Ordering::Relaxed);
        status(&executor, &world).await
    };
    let (first, second) = tokio::join!(first, second);
    assert!(first.is_err() && second == RunOutcome::Idle);
    assert_eq!(status(&executor, &world).await, RunOutcome::Idle);
}

#[test]
fn a_result_is_the_json_the_protocol_names() {
    let result = |status| serde_json::to_value(RunResult { status, head: 2 }).unwrap();
    assert_eq!(
        result(RunOutcome::Idle),
        json!({ "status": "idle", "head": 2 })
    );
    assert_eq!(
        result(RunOutcome::Done(RunStatus::Failed)),
        json!({ "status": "done", "head": 2 })
    );
    let director = "d".into();
    assert_eq!(
        result(RunOutcome::Unresolved { director }),
        json!({ "status": "unresolved", "head": 2 })
    );
    let refusal = RunOutcome::Refused(Failure::new("blobs-absent", "gone"));
    let refused = json!({
        "status": "refused", "head": 2, "refusal": { "code": "blobs-absent", "message": "gone" }
    });
    assert_eq!(result(refusal), refused);
}
