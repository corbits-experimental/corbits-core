//! The local runtime, and the executor beside it, where they could go wrong.

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use corbits_core::event::decision::Decision;
use corbits_core::event::port::InferenceOutput;
use corbits_core::event::{IsoTime, NewInput};
use corbits_core::modules::{EventName, InputName, Module, ModuleOf, OpName, StateName};
use corbits_core::ports::driven::{Inference, InferenceInput, PortContext};
use corbits_core::ports::{
    Abandoned, AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Holder,
    Inbox, Lease, ListRunsRequest, Listening, LogStore, NodeInbox, NodeLease, NodeLog, PortCall,
    PortError, PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest, RenewResult,
    RunsPage, Waiting, WaitingRequest,
};
use corbits_core::testing::{call_tool, say, tokio_clock, Scripted};
use corbits_core::time::Clock;
use corbits_core::tool::CANCEL_GRACE;
use corbits_core::{
    async_trait, json, Agent, BuildError, Cause, Command, Director, DirectorError, Draft, Executor,
    Failure, Id, LocalRuntime, Name, On, Run, RunState, RunStatus, Runs, RuntimeError, Shaped,
    Stores, Tool, ToolUse,
};
use serde::{Deserialize, Serialize};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

// A parent and a child that read their input alike.
#[derive(Clone)]
struct Child;

impl Director for Child {
    fn director_ref(&self) -> &'static str {
        "child"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        run.complete(run.input::<u32>()? * 2);
        run.finish()
    }
}

#[derive(Clone)]
struct Parent(Vec<Arc<dyn Director>>);

impl Director for Parent {
    fn director_ref(&self) -> &'static str {
        "parent"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.0
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        match run.on() {
            On::Started => run.start_child("double", &Child, run.input::<u32>()?),
            On::ChildReply("double", reply) => run.complete(reply.read::<u32>()?),
            other => return Err(format!("{other:?}").into()),
        }
        run.finish()
    }
}

#[tokio::test]
async fn a_child_runs_and_its_parent_hears() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let report = runtime
        .run(&Parent(vec![Arc::new(Child)]), 21)
        .await
        .unwrap();
    assert_eq!(report.output, Some(json!(42)));
    assert_eq!(runtime.run(&Child, 4).await.unwrap().output, Some(json!(8)));
}

#[tokio::test]
async fn another_runtime_goes_on_with_a_run() {
    let stores = Stores::in_memory();
    let agent = Agent::new("a").conversation();
    let model = |text: &str| Scripted::new([say(text)]);
    let first = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(model("one"));
    let first = first.build().unwrap();
    let run = first.start(&agent, "hi").run_id("chat").await.unwrap();
    run.settled().await.unwrap();
    first.shutdown().await;
    assert!(matches!(run.settled().await, Err(RuntimeError::Stopped)));

    let bare = LocalRuntime::builder()
        .stores(stores.clone())
        .build()
        .unwrap();
    let run = bare.open("chat").await.unwrap();
    run.send("anyone?").await.unwrap();
    let lost = run.settled().await.unwrap_err();
    assert_eq!(
        lost.to_string(),
        "run chat is decided by a, which this runtime does not hold: \
         give it to the builder by `.director(..)`, or, where another runtime of the \
         same stores holds it, wait for the run by `Runs::over(stores)`"
    );
    bare.shutdown().await;

    let next = LocalRuntime::builder()
        .stores(stores)
        .inference(model("two"))
        .director(agent);
    let run = next.build().unwrap().open("chat").await.unwrap();
    assert_eq!(run.settled().await.unwrap().reply.as_deref(), Some("two"));
}

struct Hangs(Arc<AtomicUsize>);

#[async_trait]
impl Inference for Hangs {
    async fn complete(
        &self,
        _: InferenceInput,
        ctx: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        self.0.fetch_add(1, Ordering::Relaxed);
        ctx.signal.cancelled().await;
        Err(Failure::new("aborted", "aborted"))
    }
}

#[tokio::test]
async fn a_cancel_ends_a_run_whose_model_hangs() {
    let asked = Arc::new(AtomicUsize::new(0));
    let runtime = LocalRuntime::builder()
        .inference(Hangs(asked.clone()))
        .build()
        .unwrap();
    let run = runtime.start(&Agent::new("a"), "go").await.unwrap();
    while asked.load(Ordering::Relaxed) == 0 {
        tokio::task::yield_now().await;
    }
    run.cancel("enough").await.unwrap();
    assert_eq!(run.ended().await.unwrap().status, RunStatus::Cancelled);
}

#[tokio::test(start_paused = true)]
async fn retries_wait_by_the_clock_given() {
    let model = Scripted::new([
        Failure::new("busy", "busy").with_retryable(true).into(),
        say("ok"),
    ]);
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let runtime = LocalRuntime::builder()
        .inference(model)
        .clock(clock)
        .build()
        .unwrap();
    let agent = Agent::new("a").retry(3, Duration::from_secs(3600));
    let begun = tokio::time::Instant::now();
    let report = runtime.run(&agent, "go").await.unwrap();
    assert_eq!(report.reply.as_deref(), Some("ok"));
    assert!(begun.elapsed() >= Duration::from_secs(3600));
}

#[tokio::test]
async fn many_conversations_at_once_settle() {
    let model = Scripted::new((0..400).map(|_| say("ok")));
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let agent = Agent::new("a").conversation();
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..100 {
        let (runtime, agent) = (runtime.clone(), agent.clone());
        tasks.spawn(async move {
            let run = runtime.start(&agent, "0").await.unwrap();
            run.settled().await.unwrap();
            for n in 1..4 {
                run.send(n.to_string()).await.unwrap();
                run.settled().await.unwrap();
            }
            run.state().await.unwrap().conversation.len()
        });
    }
    for turns in tasks.join_all().await {
        assert_eq!(turns, 8);
    }
}

#[tokio::test]
async fn an_executor_and_a_runtime_work_on_the_same_stores() {
    let stores = Stores::in_memory();
    let front = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new([say("one")]))
        .build()
        .unwrap();
    let agent = Agent::new("a").conversation();
    let run = front.start(&agent, "hi").run_id("chat").await.unwrap();
    run.settled().await.unwrap();
    run.send("more").await.unwrap();
    front.shutdown().await;
    let executor = Executor::builder(Name::new("second").unwrap(), stores)
        .director(agent)
        .inference(Scripted::new([say("two")]))
        .build()
        .unwrap();
    let result = executor.run(run.id()).await.unwrap();
    assert_eq!(result.status.as_str(), "idle");
}

#[derive(Serialize, Deserialize, Shaped)]
struct N {
    n: i64,
}

#[derive(Default, Serialize, Deserialize)]
struct Tally {
    sum: i64,
}
const TALLY: StateName<Tally> = StateName::new("tally");
const ADDED: EventName<N> = EventName::new("tally", "added");
const ASKED: InputName<N> = InputName::new("tally", "asked");
const DOUBLE: OpName<N, N> = OpName::new("tally", "double");

#[derive(Clone)]
struct Tallies(Vec<Arc<dyn Module>>);

impl Director for Tallies {
    fn director_ref(&self) -> &'static str {
        "tallies"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.0
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        match run.on() {
            On::Started => {
                run.record(ADDED, &N { n: 1 });
                run.call_op_once("once", DOUBLE, &N { n: 4 });
            }
            On::OpReply(reply) if reply.is(DOUBLE) => {
                let N { n } = reply.read(DOUBLE)?;
                run.complete(n + run.state().module_state(TALLY)?.sum);
            }
            On::ModuleInput(input) if input.is(ASKED) => run.record(ADDED, &input.read(ASKED)?),
            _ => {}
        }
        run.finish()
    }
}

async fn double(N { n }: N, context: PortContext) -> Result<N, String> {
    let key = context.key.unwrap();
    assert!(key.len() > 5 && key.ends_with("/once"), "{key}");
    Ok(N { n: n * 2 })
}

fn tallies() -> Tallies {
    let tally = ModuleOf::new(TALLY, 1)
        .event(ADDED, |tally, N { n }| tally.sum += n)
        .input(ASKED, |_, _| {})
        .op(DOUBLE, |_, _| {});
    Tallies(vec![tally.build().unwrap()])
}

#[tokio::test]
async fn an_op_is_served_by_a_function_of_its_types() {
    let runtime = LocalRuntime::builder()
        .director(tallies())
        .op(DOUBLE, double)
        .build()
        .unwrap();
    let run = runtime.start(&tallies(), ()).await.unwrap();
    assert_eq!(run.output::<i64>().await.unwrap(), 9);

    let why = LocalRuntime::builder()
        .director(tallies())
        .build()
        .unwrap_err();
    assert_eq!(
        why.to_string(),
        "director tallies may call tally:double, and nothing given serves it"
    );
}

#[tokio::test]
async fn a_modules_input_is_sent() {
    let runtime = LocalRuntime::builder().op(DOUBLE, double).build().unwrap();
    let run = runtime.start(&tallies(), ()).await.unwrap();
    let sent = run.send_input(ASKED, &N { n: 5 }).await;
    assert!(sent.is_ok() || sent.unwrap_err().code() == Some("run-ended"));
}

/// Long enough for whatever is to happen, and well under the 30 s a lease
/// lasts that nobody gives back.
const SOON: Duration = Duration::from_secs(10);

/// A director in a function.
#[derive(Clone)]
struct Acts {
    name: &'static str,
    hash: &'static str,
    children: Vec<Arc<dyn Director>>,
    act: fn(&mut Draft<'_>) -> Result<(), DirectorError>,
}

fn acts(name: &'static str, act: fn(&mut Draft<'_>) -> Result<(), DirectorError>) -> Acts {
    Acts {
        name,
        hash: "1",
        children: Vec::new(),
        act,
    }
}

impl Director for Acts {
    fn director_ref(&self) -> &str {
        self.name
    }
    fn hash(&self) -> &str {
        self.hash
    }
    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.children
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        (self.act)(&mut run)?;
        run.finish()
    }
}

/// Completes once as long as its input says, in milliseconds, went by.
fn sleeper() -> Acts {
    acts("sleeper", |run| {
        match run.on() {
            On::Started => {
                let wait = run.input::<u64>()?;
                run.set_timer("wake", Duration::from_millis(wait));
            }
            On::Timer("wake") => run.complete("woken"),
            _ => {}
        }
        Ok(())
    })
}

#[tokio::test(start_paused = true)]
async fn a_runtime_and_its_stores_go_by_one_clock() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let given = || LocalRuntime::builder().clock(clock.clone());
    let two = given().stores(Stores::in_memory()).build().unwrap_err();
    assert!(matches!(two, BuildError::Clocks));
    assert!(two.to_string().contains("`Stores::in_memory_at(&clock)`"));
    // Whichever is given first, and in an executor too.
    let stores = LocalRuntime::builder().stores(Stores::in_memory());
    assert!(stores.clock(clock.clone()).build().is_err());
    let name = || Name::new("e").unwrap();
    let two = Executor::builder(name(), Stores::in_memory()).director(Child);
    let two = two.clock(clock.clone()).build();
    assert!(matches!(two, Err(BuildError::Clocks)));

    let at = || Stores::in_memory_at(&clock);
    assert!(given().stores(at()).build().is_ok());
    let one = Executor::builder(name(), at()).director(Child);
    assert!(one.clock(clock.clone()).build().is_ok());
    // One that is told of the stores alone goes by theirs.
    let runtime = LocalRuntime::builder().stores(at()).build().unwrap();
    let run = runtime.start(&Child, 1).await.unwrap();
    run.ended().await.unwrap();
    let state = run.state().await.unwrap();
    let began = state.status.started_at.as_ref().unwrap();
    assert!(began.as_str().starts_with("2026-03-02"), "{began}");
}

/// Everything told to `on_problem`.
#[derive(Clone, Default)]
struct Told(Arc<Mutex<Vec<String>>>);

impl Told {
    fn hear(&self) -> impl Fn(Option<&Id>, &RuntimeError) + Send + Sync + 'static {
        let told = self.0.clone();
        move |run_id, why| {
            let run_id = run_id.map_or("the stores", |run_id| run_id.as_str());
            told.lock().unwrap().push(format!("{run_id}: {why}"));
        }
    }

    fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }

    async fn first(&self) -> String {
        let told = async {
            while self.all().is_empty() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        timeout(SOON, told).await.expect("nothing was told");
        self.all().remove(0)
    }
}

/// What becomes of one call of a store.
#[derive(Clone, Copy)]
enum Fate {
    Answers,
    Fails,
    /// It takes effect, and its caller hears of a failure.
    AnswerLost,
    Hangs,
    Panics,
}

#[derive(Clone, Copy, PartialEq)]
enum Listens {
    Promptly,
    /// At once, for nothing.
    ForNothing,
    /// As a store that polls: this long after something came.
    Late(Duration),
}

/// Stores that count what is asked of them, and fail when told to.
#[derive(Clone)]
struct Watched {
    stores: Stores,
    /// What becomes of a call, by its method.
    fate: Arc<dyn Fn(&'static str) -> Fate + Send + Sync>,
    /// How long each call takes: `None` never waits, not even for others.
    takes: Option<Duration>,
    /// When `listen` returns, other than once something came.
    listens: Listens,
    asked: Arc<AtomicUsize>,
    fails: Arc<AtomicBool>,
    /// How often the log of the run `nap` was read.
    naps: Arc<AtomicUsize>,
    /// Is sent a message as the next lease is given back.
    late: Arc<Mutex<Option<Run>>>,
}

impl Watched {
    fn over(stores: Stores) -> Self {
        Self::fated(stores, |_| Fate::Answers)
    }

    fn fated(stores: Stores, fate: impl Fn(&'static str) -> Fate + Send + Sync + 'static) -> Self {
        Self {
            stores,
            fate: Arc::new(fate),
            takes: Some(Duration::ZERO),
            listens: Listens::Promptly,
            asked: Arc::default(),
            fails: Arc::default(),
            naps: Arc::default(),
            late: Arc::default(),
        }
    }

    fn stores(&self) -> Stores {
        Stores::new(self.clone(), self.clone(), self.clone())
    }

    async fn ask<T>(
        &self,
        method: &'static str,
        call: impl Future<Output = PortCall<T>>,
    ) -> PortCall<T> {
        let nth = self.asked.fetch_add(1, Ordering::SeqCst);
        // Its words differ each time, as a real one's may.
        let failed = || Err(PortError::new(format!("no answer to {nth}")));
        if self.fails.load(Ordering::SeqCst) {
            return failed();
        }
        match self.takes {
            None => {}
            Some(Duration::ZERO) => tokio::task::yield_now().await,
            Some(takes) => tokio::time::sleep(takes).await,
        }
        match (self.fate)(method) {
            Fate::Answers => call.await,
            Fate::Fails => failed(),
            Fate::AnswerLost => {
                call.await?;
                failed()
            }
            Fate::Hangs => std::future::pending().await,
            Fate::Panics => panic!("{method} panics"),
        }
    }

    fn listening<'a>(&self, listening: Listening<'a>) -> Listening<'a> {
        match self.listens {
            Listens::Promptly => listening,
            Listens::ForNothing => Box::pin(async { Ok(()) }),
            Listens::Late(by) => Box::pin(async move {
                listening.await?;
                tokio::time::sleep(by).await;
                Ok(())
            }),
        }
    }
}

#[async_trait]
impl LogStore for Watched {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.ask("append", self.stores.log.append(req)).await
    }
    async fn read(&self, req: ReadRequest) -> PortCall<Vec<corbits_core::event::Event>> {
        if req.run_id.as_str() == "nap" {
            self.naps.fetch_add(1, Ordering::SeqCst);
        }
        self.ask("read", self.stores.log.read(req)).await
    }
}

#[async_trait]
impl NodeLog for Watched {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.ask("head", self.stores.log.head(run_id)).await
    }
    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.ask("list_runs", self.stores.log.list_runs(req)).await
    }
    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.ask("delete", self.stores.log.delete(run_id)).await
    }
}

#[async_trait]
impl Lease for Watched {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.ask("acquire", self.stores.lease.acquire(req)).await
    }
    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.ask("renew", self.stores.lease.renew(req)).await
    }
    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        let released = self.ask("release", self.stores.lease.release(req)).await;
        let late = self.late.lock().unwrap().take();
        if let Some(run) = late {
            run.send("late").await.unwrap();
            // The runtime hears of it before it lets go of the run.
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        released
    }
}

#[async_trait]
impl NodeLease for Watched {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        self.ask("abandoned", self.stores.lease.abandoned(req))
            .await
    }
    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        self.ask("holder", self.stores.lease.holder(run_id)).await
    }
    fn listen(&self) -> Listening<'_> {
        self.listening(self.stores.lease.listen())
    }
}

#[async_trait]
impl Inbox for Watched {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.ask("pull", self.stores.inbox.pull(req)).await
    }
    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.ask("ack", self.stores.inbox.ack(req)).await
    }
}

#[async_trait]
impl NodeInbox for Watched {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), Failure>> {
        self.ask("push", self.stores.inbox.push(run_id, input, not_before))
            .await
    }
    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        self.ask("waiting", self.stores.inbox.waiting(req)).await
    }
    fn listen(&self) -> Listening<'_> {
        self.listening(self.stores.inbox.listen())
    }
    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.ask("delete", self.stores.inbox.delete(run_id)).await
    }
    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.ask("close", self.stores.inbox.close(run_id)).await
    }
}

fn over(stores: &Stores) -> corbits_core::local::LocalRuntimeBuilder {
    LocalRuntime::builder().stores(stores.clone())
}

/// Waits for the end of a run that nobody opens.
async fn ends(stores: &Stores, run_id: &Id) -> Vec<String> {
    let ended = async {
        loop {
            let read = ReadRequest::new(run_id.clone());
            let events = stores.log.read(read).await.unwrap();
            let kinds = events.iter().map(|event| event.payload.kind().to_string());
            let kinds: Vec<String> = kinds.collect();
            if kinds.iter().any(|kind| kind == "run.completed") {
                return kinds;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(SOON, ended).await.expect("the run did not end")
}

/// Starts a sleeper in a runtime of its own, and shuts that down before the
/// timer is due.
async fn left_asleep(stores: &Stores, wait_ms: u64) -> Id {
    let first = over(stores).build().unwrap();
    let run = first.start(&sleeper(), wait_ms).run_id("nap");
    let run = run.await.unwrap();
    while run.state().await.unwrap().timers.is_empty() {
        tokio::task::yield_now().await;
    }
    first.shutdown().await;
    let read = ReadRequest::new(run.id().clone());
    let events = stores.log.read(read).await.unwrap();
    let last = events.last().unwrap().payload.kind();
    assert_eq!(last, "timer.set", "it was not left asleep");
    run.id().clone()
}

#[tokio::test]
async fn a_timer_of_an_earlier_process_fires_with_no_open() {
    let stores = Stores::in_memory();
    let run_id = left_asleep(&stores, 3000).await;
    let _second = over(&stores).director(sleeper()).build().unwrap();
    ends(&stores, &run_id).await;
}

#[tokio::test]
async fn a_run_whose_node_did_nothing_yet_is_taken_up() {
    // An executor alone queues no timer and starts no child, as a process
    // that went right after it appended.
    let stores = Stores::in_memory();
    let parent = Acts {
        children: vec![Arc::new(sleeper())],
        ..acts("parent", |run| {
            match run.on() {
                On::Started => run.start_child("nap", &sleeper(), 1),
                On::ChildReply("nap", _) => run.set_timer("more", Duration::from_millis(1)),
                On::Timer("more") => run.complete(()),
                _ => {}
            }
            Ok(())
        })
    };
    let node = over(&stores).build().unwrap();
    let start = corbits_core::node::start::StartRequest::new(
        Name::new("parent").unwrap(),
        serde_json::from_value(json!({ "type": "manual", "payload": null })).unwrap(),
    );
    let run_id = node
        .node()
        .start(start, &CancellationToken::new())
        .await
        .unwrap();
    node.shutdown().await;
    let alone = Executor::builder(Name::new("alone").unwrap(), stores.clone())
        .director(parent.clone())
        .build()
        .unwrap();
    alone.run(&run_id).await.unwrap();
    alone.stop().await;
    let _next = over(&stores).director(parent).build().unwrap();
    let kinds = ends(&stores, &run_id).await;
    assert!(
        kinds.iter().any(|kind| kind == "input.childEnded"),
        "{kinds:?}"
    );
}

#[tokio::test]
async fn a_run_whose_director_is_not_held_is_left_and_told_once() {
    let stores = Stores::in_memory();
    let run_id = left_asleep(&stores, 3000).await;
    let watched = Watched::over(stores.clone());
    let told = Told::default();
    let other = LocalRuntime::builder()
        .stores(watched.stores())
        .on_problem(told.hear())
        .build()
        .unwrap();
    let unresolved = "run nap is decided by sleeper, which this runtime does not hold: \
                      give it to the builder by `.director(..)`, or, where another runtime of the \
                      same stores holds it, wait for the run by `Runs::over(stores)`";
    assert_eq!(told.first().await, format!("nap: {unresolved}"));
    tokio::time::sleep(Duration::from_millis(200)).await;
    let asked = watched.asked.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(watched.asked.load(Ordering::SeqCst), asked, "a busy loop");
    // Nor is it tried with everything else that goes on.
    let quick = acts("quick", |run| {
        run.complete(());
        Ok(())
    });
    // Holding one more director tries it once.
    other.run(&quick, ()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let naps = watched.naps.load(Ordering::SeqCst);
    for _ in 0..10 {
        other.run(&quick, ()).await.unwrap();
    }
    assert_eq!(watched.naps.load(Ordering::SeqCst), naps);
    assert_eq!(told.all().len(), 1, "{:?}", told.all());
    let state = other.node().state(&run_id, &CancellationToken::new()).await;
    assert_eq!(state.unwrap().status.status, RunStatus::Running);

    // Any run started of it makes the runtime hold it.
    other.start(&sleeper(), 1).await.unwrap();
    ends(&stores, &run_id).await;
}

async fn hangs(_: N, context: PortContext) -> Result<N, String> {
    context.signal.cancelled().await;
    Err("stopped".into())
}

#[tokio::test]
async fn an_input_refused_late_reaches_its_sender_and_on_problem() {
    // Only an executor has the module, so only it can tell that this is no
    // input of it.
    const ODD: InputName<serde_json::Value> = InputName::new("tally", "asked");
    let told = Told::default();
    let runtime = LocalRuntime::builder()
        .op(DOUBLE, hangs)
        .on_problem(told.hear())
        .build()
        .unwrap();
    let run = runtime.start(&tallies(), ()).run_id("odd").await.unwrap();
    let odd = json!({ "n": "five" });
    run.clone().send_input(ODD, &odd).await.unwrap();
    // The run never settles, and its sender is told all the same.
    let why = timeout(SOON, run.settled()).await.unwrap().unwrap_err();
    assert!(matches!(why, RuntimeError::Refused(_)), "{why:?}");
    assert_eq!(told.all(), [format!("odd: {why}")]);
    // It is said once, and the run goes on.
    let again = timeout(Duration::from_millis(200), run.settled()).await;
    assert!(again.is_err(), "{again:?}");
    run.send_input(ODD, &odd).await.unwrap();
    assert!(timeout(SOON, run.output::<i64>()).await.unwrap().is_err());
    assert_eq!(told.all().len(), 2);
    // One that nobody waits for is told too, and leaves other handles be.
    run.send_input(ODD, &odd).await.unwrap();
    let third = async {
        while told.all().len() < 3 {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    timeout(SOON, third).await.expect("on_problem was not told");
    let other = runtime.open("odd").await.unwrap();
    other.cancel("enough").await.unwrap();
    assert_eq!(other.ended().await.unwrap().status, RunStatus::Cancelled);
    assert_eq!(told.all().len(), 3);
}

#[tokio::test]
async fn an_input_that_another_runtime_refused_reaches_its_sender() {
    const ODD: InputName<serde_json::Value> = InputName::new("tally", "asked");
    let stores = Stores::in_memory();
    let build = |told: &Told| {
        let runtime = over(&stores).director(tallies()).op(DOUBLE, hangs);
        runtime.on_problem(told.hear()).build().unwrap()
    };
    let [here, there] = [Told::default(), Told::default()];
    let (one, two) = (build(&here), build(&there));
    let run = two.start(&tallies(), ()).run_id("odd").await.unwrap();
    // The other holds it by then, in its op that hangs.
    while run.state().await.unwrap().in_flight.is_empty() {
        tokio::task::yield_now().await;
    }
    let run = one.open("odd").await.unwrap();
    run.send_input(ODD, &json!({ "n": "five" })).await.unwrap();
    let why = timeout(SOON, run.settled()).await.unwrap().unwrap_err();
    assert!(matches!(why, RuntimeError::Refused(_)), "{why:?}");
    assert_eq!(here.all(), [format!("odd: {why}")]);
    assert_eq!(there.all(), Vec::<String>::new());
}

#[tokio::test]
async fn a_start_whose_ops_nothing_serves_is_refused() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let why = runtime.start(&tallies(), ()).await.unwrap_err();
    assert!(
        matches!(why, RuntimeError::Build(BuildError::Unserved { .. })),
        "{why:?}"
    );
    // One it may spawn is no better.
    let parent = Parent(vec![Arc::new(tallies())]);
    let why = runtime.start(&parent, 1).await.unwrap_err();
    assert!(matches!(why, RuntimeError::Build(_)), "{why:?}");
}

#[test]
fn a_runtime_built_before_tokio_begins_when_it_is_used() {
    let stores = Stores::in_memory();
    let model = Scripted::new([say("hello")]);
    let runtime = over(&stores).inference(model).build().unwrap();
    let tokio = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let report = tokio.block_on(runtime.run(&Agent::new("a"), "hi")).unwrap();
    assert_eq!(report.reply.as_deref(), Some("hello"));
    drop(tokio);
    // Its tokio runtime went, and nobody else drives its runs.
    let tokio = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let late = tokio.block_on(async { timeout(SOON, runtime.run(&Agent::new("a"), "hi")).await });
    assert!(matches!(late, Ok(Err(RuntimeError::Stopped))), "{late:?}");
    // And one never used is dropped with no fuss.
    drop(LocalRuntime::builder().build().unwrap());
}

/// An agent whose tool runs until it is told to stop, `begun` counting.
fn stuck(begun: &Arc<AtomicUsize>, stopped: &Arc<AtomicUsize>) -> Agent {
    let (begun, stopped) = (begun.clone(), stopped.clone());
    let wait = move |_: N, used: ToolUse| {
        let (begun, stopped) = (begun.clone(), stopped.clone());
        async move {
            if begun.fetch_add(1, Ordering::SeqCst) == 0 {
                used.context.signal.cancelled().await;
                stopped.fetch_add(1, Ordering::SeqCst);
            }
            Ok::<_, String>("waited")
        }
    };
    Agent::new("stuck").tool(Tool::new("wait", "Waits.", wait))
}

async fn until_one(count: &AtomicUsize) {
    let one = async {
        while count.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    timeout(SOON, one).await.expect("it never began");
}

/// Leaves a run while its tool runs, by `leave`, and has another runtime go
/// on with it.
async fn left_in_a_tool(leave: impl AsyncFnOnce(LocalRuntime)) {
    let stores = Stores::in_memory();
    let (begun, stopped) = <(Arc<AtomicUsize>, Arc<AtomicUsize>)>::default();
    let agent = stuck(&begun, &stopped);
    let first = over(&stores)
        .inference(Scripted::new([call_tool("wait", json!({ "n": 1 }))]))
        .build()
        .unwrap();
    let run = first.start(&agent, "go").run_id("left").await.unwrap();
    until_one(&begun).await;
    drop(run);
    let left = Instant::now();
    leave(first).await;
    let second = over(&stores)
        .inference(Scripted::new([say("done")]))
        .director(agent)
        .build()
        .unwrap();
    let run = second.open("left").await.unwrap();
    let report = timeout(SOON, run.ended()).await.unwrap().unwrap();
    assert_eq!(report.status, RunStatus::Completed, "{report:?}");
    assert!(left.elapsed() < SOON);
    assert_eq!(stopped.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_shutdown_while_a_tool_runs_leaves_the_run_to_another() {
    left_in_a_tool(async |first| first.shutdown().await).await;
}

#[tokio::test]
async fn the_last_handle_dropped_leaves_its_runs_to_another() {
    left_in_a_tool(async |first| drop(first)).await;
}

#[tokio::test]
async fn a_run_left_is_taken_up_by_a_runtime_already_there() {
    let stores = Stores::in_memory();
    let (begun, stopped) = <(Arc<AtomicUsize>, Arc<AtomicUsize>)>::default();
    let agent = stuck(&begun, &stopped);
    let build = |reply| {
        let runtime = over(&stores).inference(Scripted::new([reply]));
        runtime.director(agent.clone()).build().unwrap()
    };
    let first = build(call_tool("wait", json!({ "n": 1 })));
    let run = first.start(&agent, "go").await.unwrap();
    until_one(&begun).await;
    let _second = build(say("done"));
    tokio::time::sleep(Duration::from_millis(50)).await;
    first.shutdown().await;
    ends(&stores, run.id()).await;
}

#[tokio::test(start_paused = true)]
async fn a_far_timer_costs_nothing_while_it_waits() {
    const YEAR_MS: u64 = 365 * 24 * 3600 * 1000;
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let watched = Watched::over(Stores::in_memory_at(&clock));
    let runtime = LocalRuntime::builder()
        .stores(watched.stores())
        .clock(clock)
        .build()
        .unwrap();
    let run = runtime.start(&sleeper(), YEAR_MS).await.unwrap();
    tokio::time::sleep(Duration::from_secs(60)).await;
    let asked = watched.asked.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(YEAR_MS - 3_600_000)).await;
    assert_eq!(watched.asked.load(Ordering::SeqCst), asked);
    assert_eq!(run.output::<String>().await.unwrap(), "woken");
}

#[tokio::test(start_paused = true)]
async fn stores_that_fail_for_a_while_are_asked_less_and_told_of_once() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let watched = Watched::over(Stores::in_memory_at(&clock));
    let told = Told::default();
    let runtime = LocalRuntime::builder()
        .stores(watched.stores())
        .clock(clock)
        .on_problem(told.hear())
        .build()
        .unwrap();
    let run = runtime.start(&sleeper(), 1000).run_id("nap").await.unwrap();
    watched.fails.store(true, Ordering::SeqCst);
    let asked = watched.asked.load(Ordering::SeqCst);
    let why = run.settled().await.unwrap_err();
    assert!(matches!(why, RuntimeError::Store(_)), "{why:?}");
    tokio::time::sleep(Duration::from_secs(3600)).await;
    // One look of the watch and one of the run each 5 s at most.
    let asked = watched.asked.load(Ordering::SeqCst) - asked;
    assert!(asked < 3 * 720, "asked {asked} times in an hour");
    let mut all = told.all();
    all.sort();
    assert_eq!(all.len(), 2, "{all:?}");
    assert!(all[0].starts_with("nap: no answer"), "{all:?}");
    assert!(all[1].starts_with("the stores: no answer"), "{all:?}");
    watched.fails.store(false, Ordering::SeqCst);
    // It is tried again by itself.
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert_eq!(run.output::<String>().await.unwrap(), "woken");
}

#[tokio::test(start_paused = true)]
async fn stores_that_fail_while_no_run_is_driven_are_told_of() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let watched = Watched::over(Stores::in_memory_at(&clock));
    watched.fails.store(true, Ordering::SeqCst);
    let told = Told::default();
    let runtime = LocalRuntime::builder()
        .stores(watched.stores())
        .clock(clock)
        .director(sleeper())
        .on_problem(told.hear())
        .build()
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3600)).await;
    assert_eq!(told.all().len(), 1, "{:?}", told.all());
    assert!(told.first().await.starts_with("the stores: no answer"));
    runtime.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_runtimes_on_the_same_stores_share_the_work() {
    let stores = Stores::in_memory();
    let agent = Agent::new("a").conversation();
    let runtime = |told: &Told| {
        let model = Scripted::new((0..200).map(|_| say("ok")));
        let runtime = over(&stores).inference(model).director(agent.clone());
        runtime.on_problem(told.hear()).build().unwrap()
    };
    let told = Told::default();
    let (one, two) = (runtime(&told), runtime(&told));
    let mut tasks = tokio::task::JoinSet::new();
    for n in 0..25 {
        let (one, two, agent) = (one.clone(), two.clone(), agent.clone());
        tasks.spawn(async move {
            let run = one.start(&agent, "0").run_id(format!("chat-{n}"));
            let here = run.await.unwrap();
            let there = two.open(here.id()).await.unwrap();
            for run in [&there, &here, &there] {
                run.settled().await.unwrap();
                run.send("more").await.unwrap();
            }
            here.settled().await.unwrap();
            here.state().await.unwrap().conversation.len()
        });
    }
    let all = timeout(Duration::from_secs(60), tasks.join_all()).await;
    for turns in all.expect("a wake-up was missed") {
        assert_eq!(turns, 8);
    }
    assert_eq!(told.all(), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn settled_hears_of_what_comes_before_during_and_after_it() {
    let model = Scripted::new((0..1000).map(|_| say("ok")));
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime.start(&Agent::new("a").conversation(), "0");
    let run = run.await.unwrap();
    run.settled().await.unwrap();
    for n in 1..100 {
        // Before the message is sent it is settled, and any wait begun
        // after that sees the reply.
        let turns = async {
            run.send(n.to_string()).await.unwrap();
            let waits = (0..4).map(|_| {
                let run = run.clone();
                tokio::spawn(async move { run.settled().await.unwrap() })
            });
            for wait in waits.collect::<Vec<_>>() {
                wait.await.unwrap();
            }
            run.state().await.unwrap().conversation.len()
        };
        let turns = timeout(SOON, turns).await.expect("a wake-up was missed");
        assert_eq!(turns, 2 * (n + 1));
    }
}

#[tokio::test]
async fn an_input_that_comes_as_a_run_is_let_go_of_is_taken() {
    let watched = Watched::over(Stores::in_memory());
    let model = Scripted::new((0..3).map(|_| say("ok")));
    let runtime = over(&watched.stores()).inference(model).build().unwrap();
    let run = runtime.start(&Agent::new("a").conversation(), "hi");
    let run = run.await.unwrap();
    run.settled().await.unwrap();
    *watched.late.lock().unwrap() = Some(run.clone());
    run.send("more").await.unwrap();
    timeout(SOON, run.settled()).await.unwrap().unwrap();
    assert_eq!(run.state().await.unwrap().conversation.len(), 6);
}

#[tokio::test(flavor = "multi_thread")]
async fn hundreds_of_runs_with_children_and_timers_end() {
    let parent = Acts {
        children: vec![Arc::new(sleeper())],
        ..acts("parent", |run| {
            match run.on() {
                On::Started => run.start_child("nap", &sleeper(), 20),
                On::ChildReply("nap", reply) => run.complete(reply.read::<String>()?),
                _ => {}
            }
            Ok(())
        })
    };
    let runtime = LocalRuntime::builder().build().unwrap();
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..500 {
        let (runtime, parent) = (runtime.clone(), parent.clone());
        tasks.spawn(async move {
            let run = runtime.start(&parent, ()).await.unwrap();
            run.output::<String>().await.unwrap()
        });
    }
    let all = timeout(Duration::from_secs(60), tasks.join_all()).await;
    assert!(all.unwrap().iter().all(|output| output == "woken"));
}

/// A director in a function, and its modules.
#[derive(Clone)]
struct WithModules(Acts, Vec<Arc<dyn Module>>);
impl Director for WithModules {
    fn director_ref(&self) -> &str {
        self.0.director_ref()
    }
    fn hash(&self) -> &str {
        self.0.hash()
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.1
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        self.0.decide(state, cause)
    }
}

#[tokio::test]
async fn a_timer_fires_while_a_call_hangs() {
    let impatient = acts("impatient", |run| {
        match run.on() {
            On::Started => {
                run.call_op(DOUBLE, &N { n: 1 });
                run.set_timer("enough", Duration::from_millis(20));
            }
            On::Timer("enough") => run.complete("gave up"),
            _ => {}
        }
        Ok(())
    });
    let runtime = LocalRuntime::builder().op(DOUBLE, hangs).build().unwrap();
    let run = runtime.start(&WithModules(impatient, tallies().0), ());
    let run = run.await.unwrap();
    let output = timeout(SOON, run.output::<String>()).await.unwrap();
    assert_eq!(output.unwrap(), "gave up");
}

#[tokio::test]
async fn every_tool_is_allowed_by_a_grant_the_log_names() {
    async fn hello(_: N) -> Result<&'static str, String> {
        Ok("hello")
    }
    let agent = Agent::new("a").tool(Tool::new("hello", "Greets.", hello));
    let model = Scripted::new([call_tool("hello", json!({ "n": 1 })), say("ok")]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime.start(&agent, "go").await.unwrap();
    run.ended().await.unwrap();
    let events = run.events().await.unwrap();
    let events = serde_json::to_string(&events).unwrap();
    // As `allowAll` of the TypeScript runtime answers.
    assert!(
        events.contains(r#""matched":[{"grantId":"allow-all"}]"#),
        "{events}"
    );
}

#[tokio::test]
async fn a_large_value_leaves_the_log_and_is_read_back() {
    let stores = Stores::in_memory();
    let runtime = over(&stores).build().unwrap();
    let large = acts("large", |run| {
        run.complete("x".repeat(100_000));
        Ok(())
    });
    let run = runtime.start(&large, ()).await.unwrap();
    assert_eq!(run.output::<String>().await.unwrap().len(), 100_000);
    let kept = stores.log.read(ReadRequest::new(run.id().clone())).await;
    assert!(serde_json::to_string(&kept.unwrap()).unwrap().len() < 20_000);
    let events = serde_json::to_string(&run.events().await.unwrap()).unwrap();
    assert!(events.len() > 100_000);
}

#[tokio::test]
async fn a_run_keeps_the_version_of_its_director_it_was_started_of() {
    let says = |hash, act| Acts {
        hash,
        ..acts("says", act)
    };
    let one = says("1", |run| {
        run.complete("one");
        Ok(())
    });
    let two = says("2", |run| {
        run.complete("two");
        Ok(())
    });
    let runtime = LocalRuntime::builder().build().unwrap();
    // Neither was driven when the other is held.
    let (first, second) = tokio::join!(async { runtime.start(&one, ()).await }, async {
        runtime.start(&two, ()).await
    });
    assert_eq!(first.unwrap().output::<String>().await.unwrap(), "one");
    assert_eq!(second.unwrap().output::<String>().await.unwrap(), "two");
}

#[tokio::test]
async fn a_state_has_what_its_modules_keep() {
    let runtime = LocalRuntime::builder().op(DOUBLE, hangs).build().unwrap();
    let run = runtime.start(&tallies(), ()).await.unwrap();
    run.send_input(ASKED, &N { n: 5 }).await.unwrap();
    let sum = async {
        loop {
            let state = run.state().await.unwrap();
            if state.module_state(TALLY).is_ok_and(|tally| tally.sum == 6) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    timeout(SOON, sum).await.expect("the module's state");
}

#[tokio::test(start_paused = true)]
async fn a_run_no_director_is_held_for_can_be_cancelled() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    let first = over(&stores).clock(clock.clone()).build().unwrap();
    first
        .start(&sleeper(), 1_000_000_000)
        .run_id("nap")
        .await
        .unwrap();
    first.shutdown().await;
    let other = over(&stores).clock(clock).build().unwrap();
    let run = other.open("nap").await.unwrap();
    run.cancel("enough").await.unwrap();
    let ended = async {
        while run.state().await.unwrap().status.status == RunStatus::Running {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    timeout(Duration::from_secs(60), ended).await.unwrap();
    // Its trouble went with it.
    assert_eq!(run.ended().await.unwrap().status, RunStatus::Cancelled);
}

#[tokio::test]
async fn a_child_that_cannot_start_is_told() {
    let parent = Acts {
        children: vec![Arc::new(sleeper())],
        ..acts("parent", |run| {
            if let On::Started = run.on() {
                run.start_child("nap", &sleeper(), 1);
            }
            Ok(())
        })
    };
    let told = Told::default();
    let runtime = LocalRuntime::builder().on_problem(told.hear());
    let runtime = runtime.build().unwrap();
    // The id the child is to have.
    let other = runtime
        .start(&sleeper(), 1)
        .run_id("p-nap-1")
        .await
        .unwrap();
    other.ended().await.unwrap();
    let run = runtime.start(&parent, ()).run_id("p").await.unwrap();
    let why = timeout(SOON, run.settled()).await.unwrap().unwrap_err();
    assert_eq!(why.code(), Some("child-not-started"), "{why}");
    // It stands however often the run is looked at, and is told once.
    run.signal("go", ()).await.unwrap();
    let why = timeout(SOON, run.settled()).await.unwrap().unwrap_err();
    assert_eq!(why.code(), Some("child-not-started"), "{why}");
    assert_eq!(told.all().len(), 1, "{:?}", told.all());
    run.cancel("enough").await.unwrap();
    let ended = timeout(SOON, run.ended()).await.unwrap().unwrap();
    assert_eq!(ended.status, RunStatus::Cancelled);
}

/// Completes with what its child slept to, after one more timer.
fn napper() -> Acts {
    Acts {
        children: vec![Arc::new(sleeper())],
        ..acts("napper", |run| {
            match run.on() {
                On::Started => run.start_child("nap", &sleeper(), 5),
                On::ChildReply("nap", _) => run.set_timer("more", Duration::from_millis(5)),
                On::Timer("more") => run.complete("rested"),
                _ => {}
            }
            Ok(())
        })
    }
}

/// How long a run may take when it must first wait out a lease that nobody
/// gave back, by a paused clock.
const LATE: Duration = Duration::from_secs(120);

#[tokio::test(start_paused = true)]
async fn an_append_whose_answer_is_lost_still_queues_its_timers_and_starts_its_children() {
    for lost in 0..12 {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let appends = AtomicUsize::new(0);
        let watched = Watched::fated(Stores::in_memory_at(&clock), move |method| {
            // The first is of the start itself, which its caller hears of.
            if method == "append" && appends.fetch_add(1, Ordering::SeqCst) == lost + 1 {
                return Fate::AnswerLost;
            }
            Fate::Answers
        });
        let runtime = over(&watched.stores()).clock(clock).build().unwrap();
        let run = runtime.start(&napper(), ()).await.unwrap();
        let output = timeout(LATE, run.output::<String>()).await;
        let output = output.unwrap_or_else(|_| panic!("stuck once append {lost} was lost"));
        assert_eq!(output.unwrap(), "rested");
    }
}

#[tokio::test(start_paused = true)]
async fn a_runtime_that_falls_silent_at_any_moment_leaves_its_run_to_another() {
    for (until, beside) in (0..150).step_by(3).flat_map(|n| [(n, false), (n, true)]) {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let stores = Stores::in_memory_at(&clock);
        let asked = AtomicUsize::new(0);
        let silent = Watched::fated(stores.clone(), move |_| {
            if asked.fetch_add(1, Ordering::SeqCst) < until {
                Fate::Answers
            } else {
                Fate::Hangs
            }
        });
        let build = |stores: &Stores| {
            let runtime = over(stores).clock(clock.clone()).director(napper());
            runtime.build().unwrap()
        };
        let there = beside.then(|| build(&stores));
        let first = build(&silent.stores());
        let _ = timeout(SOON, first.start(&napper(), ()).run_id("left")).await;
        let second = there.unwrap_or_else(|| build(&stores));
        let run = match second.open("left").await {
            Ok(run) => run,
            // It fell silent before it wrote anything.
            Err(why) if why.code() == Some("no-such-run") => continue,
            Err(why) => panic!("{why}"),
        };
        let output = timeout(LATE, run.output::<String>()).await;
        let output = output.unwrap_or_else(|_| panic!("stuck, silent from call {until}"));
        assert_eq!(output.unwrap(), "rested");
    }
}

#[tokio::test(start_paused = true)]
async fn a_child_whose_start_failed_under_a_lease_that_stays_is_started() {
    for failing in 1..8 {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let (appends, releases) = (AtomicUsize::new(0), AtomicBool::new(true));
        let watched = Watched::fated(Stores::in_memory_at(&clock), move |method| {
            let fails = match method {
                "append" => {
                    let fails = appends.fetch_add(1, Ordering::SeqCst) == failing;
                    releases.fetch_and(!fails, Ordering::SeqCst);
                    fails
                }
                // The next one after it, so its lease lasts its time.
                "release" => !releases.swap(true, Ordering::SeqCst),
                _ => false,
            };
            if fails {
                Fate::Fails
            } else {
                Fate::Answers
            }
        });
        let runtime = over(&watched.stores()).clock(clock).build().unwrap();
        let run = runtime.start(&napper(), ()).await.unwrap();
        let output = answered(async || run.output::<String>().await);
        let output = timeout(LATE, output).await;
        let output = output.unwrap_or_else(|_| panic!("stuck once append {failing} failed"));
        assert_eq!(output, "rested");
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_opened_after_its_store_panicked_goes_on() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let once = AtomicBool::new(true);
    // The timer is set in the log, and this is its input being queued.
    let watched = Watched::fated(Stores::in_memory_at(&clock), move |method| {
        if method == "push" && once.swap(false, Ordering::SeqCst) {
            return Fate::Panics;
        }
        Fate::Answers
    });
    let told = Told::default();
    let runtime = over(&watched.stores())
        .clock(clock)
        .on_problem(told.hear())
        .build()
        .unwrap();
    let run = runtime.start(&sleeper(), 1000).run_id("nap").await.unwrap();
    let why = timeout(LATE, run.ended()).await.unwrap().unwrap_err();
    assert!(matches!(why, RuntimeError::Store(_)), "{why:?}");
    assert_eq!(told.first().await, format!("nap: {why}"));
    let run = runtime.open("nap").await.unwrap();
    let output = timeout(LATE, run.output::<String>()).await.unwrap();
    assert_eq!(output.unwrap(), "woken");
}

#[tokio::test(start_paused = true)]
async fn an_input_that_takes_up_a_run_first_leaves_it_nothing_owed() {
    // The first runtime sets a timer and goes before it queues it. Another
    // takes the run up for a message, before it hears that the run was left.
    for sent in (29_000..32_000).step_by(100) {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let stores = Stores::in_memory_at(&clock);
        let appends = Arc::new(AtomicUsize::new(0));
        let appended = appends.clone();
        let gone = Watched::fated(stores.clone(), move |method| {
            let before = appends.load(Ordering::SeqCst);
            if method == "append" {
                appends.fetch_add(1, Ordering::SeqCst);
            }
            // The start, the fence and the decision to set a timer.
            if before < 3 {
                Fate::Answers
            } else {
                Fate::Hangs
            }
        });
        let slow = Watched {
            takes: Some(Duration::from_millis(100)),
            listens: Listens::Late(Duration::from_secs(5)),
            ..Watched::over(stores.clone())
        };
        let build = |stores: &Stores| {
            let runtime = over(stores).clock(clock.clone()).director(sleeper());
            runtime.build().unwrap()
        };
        let first = build(&gone.stores());
        let run = first.start(&sleeper(), 40_000).run_id("left");
        run.await.unwrap();
        let begun = tokio::time::Instant::now();
        while appended.load(Ordering::SeqCst) < 3 {
            tokio::task::yield_now().await;
        }
        let second = build(&slow.stores());
        let run = second.open("left").await.unwrap();
        tokio::time::sleep_until(begun + Duration::from_millis(sent)).await;
        run.send("hello?").await.unwrap();
        let output = timeout(LATE, run.output::<String>()).await;
        let output = output.unwrap_or_else(|_| panic!("stuck, sent after {sent} ms"));
        assert_eq!(output.unwrap(), "woken");
    }
}

/// Numbers that look random and are the same each time.
fn numbers(seed: u64) -> impl Fn() -> u64 {
    let last = Mutex::new(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    move || {
        let mut last = last.lock().unwrap();
        *last ^= *last << 13;
        *last ^= *last >> 7;
        *last ^= *last << 17;
        *last
    }
}

/// `call` until a store answers it, and nobody else holds the run.
async fn answered<T>(call: impl AsyncFn() -> Result<T, RuntimeError>) -> T {
    loop {
        match call().await {
            Ok(answer) => return answer,
            Err(RuntimeError::Store(_)) => {}
            Err(why) if why.code() == Some("run-busy") => {}
            Err(why) => panic!("{why}"),
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(start_paused = true)]
async fn runs_of_two_runtimes_end_whatever_their_stores_failed_at() {
    for seed in 1..=30 {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let calm = Arc::new(AtomicBool::new(false));
        let (number, is_calm) = (numbers(seed), calm.clone());
        let watched = Watched::fated(Stores::in_memory_at(&clock), move |_| {
            if is_calm.load(Ordering::SeqCst) {
                return Fate::Answers;
            }
            match number() % 10 {
                0 | 1 => Fate::Fails,
                2 => Fate::AnswerLost,
                _ => Fate::Answers,
            }
        });
        let build = || {
            let runtime = over(&watched.stores()).clock(clock.clone());
            runtime.director(napper()).build().unwrap()
        };
        let runtimes = [build(), build()];
        for n in 0..6 {
            let run_id = format!("nap-{n}");
            answered(async || {
                let start = runtimes[n % 2].start(&napper(), ()).run_id(&run_id);
                match start.await {
                    // An earlier try was written, and its answer lost.
                    Err(why) if why.code() == Some("run-exists") => Ok(()),
                    started => started.map(drop),
                }
            })
            .await;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        calm.store(true, Ordering::SeqCst);
        for n in 0..6 {
            // By the one that did not start it.
            let runtime = &runtimes[(n + 1) % 2];
            let output = answered(async || {
                let run = runtime.open(&format!("nap-{n}")).await?;
                run.output::<String>().await
            });
            let output = timeout(LATE, output).await;
            let output = output.unwrap_or_else(|_| panic!("nap-{n} of seed {seed} is stuck"));
            assert_eq!(output, "rested");
        }
    }
}

#[test]
fn a_store_that_tells_of_nothing_keeps_nobody_from_running() {
    let (done, is_done) = std::sync::mpsc::channel();
    // On a thread of its own: one that never yields cannot be timed out.
    std::thread::spawn(move || {
        let tokio = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        tokio.block_on(async {
            let restless = Watched {
                takes: None,
                listens: Listens::ForNothing,
                ..Watched::over(Stores::in_memory())
            };
            let runtime = over(&restless.stores()).build().unwrap();
            runtime.run(&sleeper(), 1).await.unwrap();
            let asked = restless.asked.load(Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(200)).await;
            restless.asked.load(Ordering::SeqCst) - asked
        });
        done.send(()).unwrap();
    });
    is_done.recv_timeout(SOON).expect("nothing else ran");
}

#[tokio::test(start_paused = true)]
async fn a_store_that_panics_once_as_work_is_looked_for_stops_nothing() {
    for panics in ["waiting", "abandoned", "list_runs"] {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let stores = Stores::in_memory_at(&clock);
        let first = over(&stores).clock(clock.clone()).build().unwrap();
        let run = first.start(&sleeper(), 60_000).await.unwrap();
        first.shutdown().await;
        let once = AtomicBool::new(true);
        let watched = Watched::fated(stores, move |method| {
            // The first call is that of the look, before any run is driven.
            if method == panics && once.swap(false, Ordering::SeqCst) {
                return Fate::Panics;
            }
            Fate::Answers
        });
        let second = over(&watched.stores()).clock(clock).director(sleeper());
        let second = second.build().unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        let run = second.open(run.id()).await.unwrap();
        let output = timeout(LATE, run.output::<String>()).await.unwrap();
        assert_eq!(output.unwrap(), "woken", "{panics}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_on_problem_that_panics_stops_no_run() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let watched = Watched::over(Stores::in_memory_at(&clock));
    let runtime = over(&watched.stores())
        .clock(clock)
        .on_problem(|_, why| panic!("told of {why}"))
        .build()
        .unwrap();
    let run = runtime.start(&sleeper(), 1000).await.unwrap();
    watched.fails.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(20)).await;
    watched.fails.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(20)).await;
    assert_eq!(run.output::<String>().await.unwrap(), "woken");
}

#[tokio::test]
async fn an_agent_made_again_brings_its_own_tools() {
    // As one made for each request, with what that request may use.
    let agent = |says: &'static str| {
        let tool = move |_: N| async move { Ok::<_, String>(says) };
        Agent::new("a").tool(Tool::new("ask", "Asks.", tool))
    };
    let replies = [(); 2].map(|()| [call_tool("ask", json!({ "n": 1 })), say("ok")]);
    let runtime = LocalRuntime::builder().inference(Scripted::new(replies.into_iter().flatten()));
    let runtime = runtime.build().unwrap();
    for says in ["first", "second"] {
        let run = runtime.start(&agent(says), "go").await.unwrap();
        run.ended().await.unwrap();
        let events = serde_json::to_string(&run.events().await.unwrap()).unwrap();
        assert!(events.contains(says), "{events}");
    }
}

#[tokio::test]
async fn a_run_that_was_deleted_is_no_run() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&sleeper(), 1).await.unwrap();
    run.ended().await.unwrap();
    let stop = CancellationToken::new();
    let removal = corbits_core::node::Removal::Run;
    let removed = runtime.node().remove(run.id(), &removal, &stop);
    removed.await.unwrap();
    let why = timeout(SOON, run.ended()).await.unwrap().unwrap_err();
    assert_eq!(why.code(), Some("no-such-run"), "{why}");
}

// --- A call that is cancelled ---

/// A run that calls a tool which takes `takes` and hears no signal.
fn deaf(takes: Duration) -> corbits_core::DirectorFn {
    const LAND: corbits_core::ToolName<N, &str> = corbits_core::ToolName::new("land");
    let land = move |_: N| async move {
        tokio::time::sleep(takes).await;
        Ok::<_, String>("it landed")
    };
    let calls = corbits_core::DirectorFn::new("deaf", "1", |run| {
        if let On::Started = run.on() {
            run.call_tool(LAND, &N { n: 1 });
        }
        Ok(())
    });
    calls.tool(Tool::new("land", "Lands.", land))
}

/// The `outcome.tools.run` in the log, once there is one.
async fn landed(run: &Run) -> Option<serde_json::Value> {
    let events = json!(run.events().await.unwrap());
    let mut events = events.as_array().unwrap().iter();
    let outcome = events.find(|event| event["kind"] == "outcome.tools.run");
    outcome.map(|event| event["data"]["result"].clone())
}

#[tokio::test(start_paused = true)]
async fn what_landed_as_a_call_was_cancelled_is_reported() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&deaf(Duration::from_secs(4)), ()).await;
    let run = run.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let asked = tokio::time::Instant::now();
    run.cancel("enough").await.unwrap();
    let report = run.ended().await.unwrap();
    assert_eq!(report.status, RunStatus::Cancelled);
    // The run is over at once, and its tool still has its time.
    assert!(asked.elapsed() < Duration::from_secs(1));
    assert!(landed(&run).await.is_none());
    tokio::time::sleep(CANCEL_GRACE).await;
    let outcome = landed(&run).await.expect("what became of the call");
    assert_eq!(outcome["ok"], true, "{outcome}");
    assert!(outcome.to_string().contains("it landed"), "{outcome}");
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_hangs_is_given_up_on_after_its_grace() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let hour = Duration::from_secs(3600);
    let run = runtime.start(&deaf(hour), ()).await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    run.cancel("enough").await.unwrap();
    run.ended().await.unwrap();
    tokio::time::sleep(CANCEL_GRACE - Duration::from_secs(1)).await;
    assert!(landed(&run).await.is_none());
    tokio::time::sleep(Duration::from_secs(2)).await;
    let outcome = landed(&run).await.expect("what became of the call");
    assert_eq!(outcome["error"]["code"], "aborted", "{outcome}");
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_hangs_holds_up_no_shutdown() {
    let stores = Stores::in_memory();
    let runtime = over(&stores).build().unwrap();
    let hour = Duration::from_secs(3600);
    let run = runtime.start(&deaf(hour), ()).await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let asked = tokio::time::Instant::now();
    runtime.shutdown().await;
    assert!(
        asked.elapsed() < Duration::from_secs(1),
        "{:?}",
        asked.elapsed()
    );
    // Whoever takes the run up finds out what became of the call.
    let log = stores.log.read(ReadRequest::new(run.id().clone())).await;
    assert!(!json!(log.unwrap())
        .to_string()
        .contains("outcome.tools.run"));
}

/// Keeps a tally of the version it is given, starts a keeper if it is a
/// parent, and waits until that ended or a signal tells it what to do.
#[derive(Clone)]
struct Keeper {
    name: &'static str,
    version: String,
    modules: Vec<Arc<dyn Module>>,
    children: Vec<Arc<dyn Director>>,
}

fn keeper(version: u64) -> Keeper {
    let tally = ModuleOf::new(TALLY, version).event(ADDED, |tally, N { n }| tally.sum += n);
    Keeper {
        name: "keeper",
        version: version.to_string(),
        modules: vec![tally.build().unwrap()],
        children: Vec::new(),
    }
}

fn parent(version: u64) -> Keeper {
    Keeper {
        name: "parent",
        children: vec![Arc::new(keeper(version))],
        ..keeper(version)
    }
}

impl Director for Keeper {
    fn director_ref(&self) -> &str {
        self.name
    }
    fn hash(&self) -> &str {
        &self.version
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.modules
    }
    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.children
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        match run.on() {
            On::Started => {
                run.record(ADDED, &N { n: 1 });
                if !self.children.is_empty() {
                    run.start_child("c", &self.children[0], ());
                }
            }
            On::ChildReply("c", _) | On::Signal("end", _) => run.complete(()),
            On::Signal("stop", _) => run.stop_child("c"),
            On::Signal("say", _) => {
                let said =
                    json!({ "messageId": "m", "to": "parent", "message": { "content": "hi" } });
                let said = Decision::MessageSent(serde_json::from_value(said).unwrap());
                return Ok(vec![Command::Append(said)]);
            }
            _ => {}
        }
        run.finish()
    }
}

/// Stores with a parent `p` and its child `p-c-1`, a keeper, which were sent
/// these signals, by run, and took them in a process that went before it did
/// what it owed the other for them.
async fn untold(clock: &Clock, signals: &[(&str, &str)]) -> Stores {
    let stores = Stores::in_memory_at(clock);
    let runs = Runs::over(stores.clone());
    let run = runs.start("parent", &()).run_id("p").await.unwrap();
    // An executor alone does nothing of what the log says is owed.
    let alone = Executor::builder(Name::new("alone").unwrap(), stores.clone())
        .director(parent(2))
        .build()
        .unwrap();
    let never = CancellationToken::new();
    alone.run(run.id()).await.unwrap();
    // Nor does a runtime shut down, but it lends its node.
    let shut = over(&stores).build().unwrap();
    shut.shutdown().await;
    let served = shut.node().serve_duties(run.id(), None, &never).await;
    served.unwrap();
    let child = Id::new("p-c-1").unwrap();
    alone.run(&child).await.unwrap();
    for (run_id, signal) in signals {
        let run = runs.open(run_id).await.unwrap();
        run.signal(signal, ()).await.unwrap();
        alone.run(run.id()).await.unwrap();
    }
    alone.stop().await;
    stores
}

/// Stores of which each call takes a millisecond, so a loop over them takes
/// time too.
fn slow(stores: Stores) -> Watched {
    Watched {
        takes: Some(Duration::from_millis(1)),
        ..Watched::over(stores)
    }
}

/// How a run stands, by its log.
async fn status_of(stores: &Stores, run_id: &str) -> RunStatus {
    let run = Runs::over(stores.clone()).open(run_id).await.unwrap();
    run.state().await.unwrap().status.status
}

#[tokio::test(start_paused = true)]
async fn a_child_whose_parent_ended_waits_for_its_end_at_rest() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p", "end")]).await;
    let watched = slow(stores.clone());
    // It holds the director of neither.
    let other = LocalRuntime::builder()
        .stores(watched.stores())
        .build()
        .unwrap();
    // Seen and left alone, and then asked for.
    tokio::time::sleep(Duration::from_millis(500)).await;
    other.open("p-c-1").await.unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    let asked = watched.asked.load(Ordering::SeqCst);
    assert!(asked < 200, "a busy loop: {asked}");
    // No worker took its cancel in time, so the node ends it.
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
}

#[tokio::test(start_paused = true)]
async fn a_child_whose_parent_ended_is_taken_up_once_its_director_is_held() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p", "end")]).await;
    let watched = slow(stores.clone());
    let other = LocalRuntime::builder()
        .stores(watched.stores())
        .build()
        .unwrap();
    // Seen and left alone, and then asked for.
    tokio::time::sleep(Duration::from_millis(500)).await;
    other.open("p-c-1").await.unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    other.start(&keeper(2), ()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
}

#[tokio::test(start_paused = true)]
async fn a_child_that_is_refused_is_ended_once_its_parent_has() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p", "end")]).await;
    let watched = slow(stores.clone());
    // Its log is of a version of the module that this one does not read.
    let older = LocalRuntime::builder()
        .stores(watched.stores())
        .director(keeper(1))
        .build()
        .unwrap();
    // Seen and left alone, and then asked for.
    tokio::time::sleep(Duration::from_millis(500)).await;
    older.open("p-c-1").await.unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    let asked = watched.asked.load(Ordering::SeqCst);
    assert!(asked < 200, "a busy loop: {asked}");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
}

#[tokio::test(start_paused = true)]
async fn a_parent_no_director_is_held_for_is_left_once_its_child_ended() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p-c-1", "end")]).await;
    let watched = slow(stores.clone());
    let other = LocalRuntime::builder()
        .stores(watched.stores())
        .build()
        .unwrap();
    // Seen and left alone, and then asked for.
    tokio::time::sleep(Duration::from_millis(500)).await;
    other.open("p").await.unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    let asked = watched.asked.load(Ordering::SeqCst);
    assert!(asked < 200, "a busy loop: {asked}");
    // What it is owed waits for whoever holds its director.
    let only = WaitingRequest::only(Id::new("p").unwrap());
    assert_eq!(stores.inbox.waiting(only).await.unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn two_runs_left_here_do_not_wake_one_another_without_end() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    // The child is owed a cancel, and the parent a message.
    let stores = untold(&clock, &[("p", "stop"), ("p-c-1", "say")]).await;
    let watched = slow(stores.clone());
    let _other = LocalRuntime::builder()
        .stores(watched.stores())
        .build()
        .unwrap();
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    let asked = watched.asked.load(Ordering::SeqCst);
    assert!(asked < 200, "a busy loop: {asked}");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
    assert_eq!(status_of(&stores, "p").await, RunStatus::Running);
}

/// A runtime that refuses the parent and the child of [`untold`], for it reads
/// an older version of their module, once it left them alone.
async fn refusing(watched: &Watched, told: &Told) -> LocalRuntime {
    let runtime = LocalRuntime::builder()
        .stores(watched.stores())
        .director(parent(1))
        .on_problem(told.hear())
        .build()
        .unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    let told = told.all();
    assert!(!told.is_empty());
    let refused = |why: &String| why.contains("the run was written under tally@2");
    assert!(told.iter().all(refused), "{told:?}");
    runtime
}

#[tokio::test(start_paused = true)]
async fn a_refused_child_is_taken_up_once_its_version_is_held() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p", "end")]).await;
    let (watched, told) = (slow(stores.clone()), Told::default());
    let runtime = refusing(&watched, &told).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    runtime.serving().director(parent(2)).unwrap();
    // Not once its cancel is due: that is three seconds away.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
    assert_eq!(told.all().len(), 1, "{:?}", told.all());
}

#[tokio::test(start_paused = true)]
async fn a_refused_parent_is_taken_up_once_its_version_is_held() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p-c-1", "end")]).await;
    let (watched, told) = (slow(stores.clone()), Told::default());
    let runtime = refusing(&watched, &told).await;
    // Another director changes nothing, and what is wrong is not told again.
    let asked = watched.asked.load(Ordering::SeqCst);
    runtime.serving().director(sleeper()).unwrap();
    tokio::time::sleep(Duration::from_secs(20)).await;
    let asked = watched.asked.load(Ordering::SeqCst) - asked;
    assert!(asked < 100, "a busy loop: {asked}");
    assert_eq!(status_of(&stores, "p").await, RunStatus::Running);
    runtime.serving().director(parent(2)).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(status_of(&stores, "p").await, RunStatus::Completed);
    assert_eq!(told.all().len(), 1, "{:?}", told.all());
}

#[tokio::test(start_paused = true)]
async fn a_refused_child_is_ended_though_its_holder_dies_as_its_end_is_due() {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = untold(&clock, &[("p", "end")]).await;
    let (watched, told) = (slow(stores.clone()), Told::default());
    let _runtime = refusing(&watched, &told).await;
    // Another holds it as its cancel is due, five seconds after it came, and
    // is never heard of again.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let acquire = AcquireRequest::new(
        Id::new("p-c-1").unwrap(),
        Name::new("dies").unwrap(),
        3_000.try_into().unwrap(),
    );
    let held = stores.lease.acquire(acquire).await.unwrap();
    assert!(matches!(held, AcquireResult::Acquired { .. }));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Running);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(status_of(&stores, "p-c-1").await, RunStatus::Cancelled);
}
