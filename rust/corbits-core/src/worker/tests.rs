//! A worker against a hub of this process: the stores in memory, over HTTP,
//! whose claims answer what each test tells them to.

mod parked;

use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use super::say as say_on_stderr;
use super::*;
use crate::director::{Cause, Command, Director, DirectorError};
use crate::event::port::InferenceOutput;
use crate::event::shapes::Trigger;
use crate::event::text::NonEmpty;
use crate::node::start::StartRequest;
use crate::node::Node;
use crate::ports::driven::{Inference, InferenceInput, PortContext};
use crate::ports::stores::Stores;
use crate::ports::{ReadRequest, WaitingRequest};
use crate::state::{RunState, RunStatus};
use crate::testing::{call_tool, say, Scripted};
use crate::{Agent, Shape, Tool};

/// What a hub answers.
enum Answer {
    Said(u16, Value),
    /// As its stores do. A claim is held for good.
    Stored,
    /// The runs that something came for, or that no worker has or whose
    /// worker left them, once there are any.
    Waiting,
    /// Nothing, ever.
    Silent,
}

use Answer::{Said, Silent, Stored, Waiting};

/// What a hub answers a path, asked for the nth time from 0.
type Answers = Box<dyn Fn(&str, usize) -> Answer + Send + Sync>;

struct Hub {
    stores: Stores,
    answers: Answers,
    took: Mutex<Vec<(String, Value)>>,
}

impl Hub {
    async fn start(
        answers: impl Fn(&str, usize) -> Answer + Send + Sync + 'static,
    ) -> (Arc<Self>, String) {
        let hub = Arc::new(Self {
            stores: Stores::in_memory(),
            answers: Box::new(answers),
            took: Mutex::default(),
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        // As an operator may write it: every path is still the hub's own.
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let serving = hub.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serving.clone().serve(stream));
            }
        });
        (hub, endpoint)
    }

    async fn serve(self: Arc<Self>, mut stream: TcpStream) {
        let Some((path, body)) = request(&mut stream).await else {
            return;
        };
        let nth = self.asked(&path).len();
        self.took.lock().unwrap().push((path.clone(), body.clone()));
        let (status, answer) = match (self.answers)(&path, nth) {
            Said(status, answer) => (status, answer),
            Stored => (200, self.store(&path, body).await),
            Waiting => (200, self.waiting().await),
            Silent => std::future::pending().await,
        };
        let answer = answer.to_string();
        let length = answer.len();
        let head = format!("HTTP/1.1 {status} x\r\nconnection: close\r\ncontent-length: {length}");
        let _ = stream
            .write_all(format!("{head}\r\n\r\n{answer}").as_bytes())
            .await;
    }

    async fn waiting(&self) -> Value {
        let most = std::num::NonZeroU64::new(10).unwrap();
        loop {
            let Stores { lease, inbox, .. } = &self.stores;
            let waiting = inbox.waiting(WaitingRequest::new(most)).await.unwrap();
            let left = lease.abandoned(WaitingRequest::new(most)).await.unwrap();
            let waiting = waiting.into_iter().map(|run| run.run_id);
            let run_ids: Vec<_> = waiting
                .chain(left.into_iter().map(|run| run.run_id))
                .collect();
            if !run_ids.is_empty() {
                return json!({ "runIds": run_ids });
            }
            sleep(Duration::from_millis(5)).await;
        }
    }

    async fn store(&self, path: &str, body: Value) -> Value {
        let Stores {
            log, lease, inbox, ..
        } = &self.stores;
        match path {
            "/work/identity" => json!({ "executorId": "worker-7" }),
            "/work/claim" => std::future::pending().await,
            "/ports/log-store/read" => sent(log.read(read(body)).await),
            "/ports/log-store/append" => sent(log.append(read(body)).await),
            "/ports/lease/acquire" => sent(lease.acquire(read(body)).await),
            "/ports/lease/renew" => sent(lease.renew(read(body)).await),
            "/ports/lease/release" => sent(lease.release(read(body)).await),
            "/ports/inbox/pull" => sent(inbox.pull(read(body)).await),
            "/ports/inbox/ack" => sent(inbox.ack(read(body)).await),
            _ => panic!("the worker asked for {path}"),
        }
    }

    fn node(&self) -> Node {
        let Stores {
            log, lease, inbox, ..
        } = self.stores.clone();
        Node::new(Name::new("hub").unwrap(), log, lease, inbox, None)
    }

    /// Starts a run of the agent `a`.
    async fn run(&self, run_id: &str) {
        let trigger = Trigger {
            kind: NonEmpty::new("manual").unwrap(),
            payload: json!("Hi"),
        };
        let mut request = StartRequest::new(Name::new("a").unwrap(), trigger);
        request.run_id = Some(id(run_id));
        let going = CancellationToken::new();
        self.node().start(request, &going).await.unwrap();
    }

    async fn state(&self, run_id: &str) -> RunState {
        let going = CancellationToken::new();
        self.node().state(&id(run_id), &going).await.unwrap()
    }

    /// Every body `path` was asked with.
    fn asked(&self, path: &str) -> Vec<Value> {
        let took = self.took.lock().unwrap();
        let of = took.iter().filter(|(taken, _)| taken == path);
        of.map(|(_, body)| body.clone()).collect()
    }

    /// Waits until `path` was asked `times` times.
    async fn until(&self, path: &str, times: usize) {
        let asked = async {
            while self.asked(path).len() < times {
                sleep(Duration::from_millis(5)).await;
            }
        };
        soon(asked).await;
    }
}

/// What comes of `work`, which a broken worker may never do.
#[track_caller]
fn soon<T>(work: impl Future<Output = T>) -> impl Future<Output = T> {
    let asked = std::panic::Location::caller();
    async move {
        let done = tokio::time::timeout(Duration::from_secs(10), work).await;
        done.unwrap_or_else(|_| panic!("still waiting at {asked}"))
    }
}

/// Reads one request, and says its path and body.
async fn request(stream: &mut TcpStream) -> Option<(String, Value)> {
    let mut read = Vec::new();
    loop {
        if stream.read_buf(&mut read).await.ok()? == 0 {
            return None;
        }
        let text = String::from_utf8_lossy(&read);
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or_default();
        if let Ok(body) = serde_json::from_str(body) {
            return Some((head.split(' ').nth(1)?.into(), body));
        }
    }
}

fn read<T: DeserializeOwned>(body: Value) -> T {
    serde_json::from_value(body).unwrap()
}

fn sent(answer: Result<impl Serialize, PortError>) -> Value {
    serde_json::to_value(answer.unwrap()).unwrap()
}

fn id(run_id: &str) -> Id {
    Id::new(run_id).unwrap()
}

fn offer(run_ids: &[&str]) -> Answer {
    Said(200, json!({ "runIds": run_ids }))
}

fn refusal(status: u16, detail: &str) -> Answer {
    Said(status, json!({ "error": "refused", "detail": detail }))
}

/// What a worker told of, in words, each with the run's id.
#[derive(Clone, Default)]
struct Heard(Arc<Mutex<Vec<Told>>>);

type Told = (Option<String>, String);

impl Heard {
    fn all(&self) -> Vec<Told> {
        self.0.lock().unwrap().clone()
    }
}

/// A worker of the agent `a`, which has a tool, and what it tells of.
fn worker(endpoint: &str, model: impl Inference + 'static) -> (WorkerBuilder, Heard) {
    let echo = |_| async { Ok::<_, Failure>("Hi") };
    let echo = Tool::with_shape("echo", "", Shape::object(), echo);
    let heard = Heard::default();
    let told = heard.clone();
    let hub = HttpPorts::builder(endpoint, "a-token").build().unwrap();
    let builder = Worker::builder(hub)
        .director(Agent::new("a").tool(echo))
        .inference(model)
        .on_problem(move |run_id, why| {
            if let Some(RunRefused(failure)) = why.downcast_ref() {
                assert!(failure.code().is_some());
            }
            let run_id = run_id.map(ToString::to_string);
            told.0.lock().unwrap().push((run_id, why.to_string()));
        });
    (builder, heard)
}

/// Lets a worker work until `stop`, in the background: its future is `Send`.
fn work(worker: WorkerBuilder, stop: &CancellationToken) -> task::JoinHandle<Outcome> {
    let worker = worker.build().unwrap();
    tokio::spawn(worker.run_until(stop.clone().cancelled_owned()))
}

type Outcome = Result<(), PortError>;

/// How a worker ended, which it does soon.
async fn ended(working: task::JoinHandle<Outcome>) -> Outcome {
    soon(working).await.unwrap()
}

/// A model that says when it is asked, and takes `wait` to answer.
struct Slow {
    asked: Arc<Notify>,
    wait: Duration,
}

impl Slow {
    fn new(wait: Duration) -> (Self, Arc<Notify>) {
        let asked = Arc::new(Notify::new());
        let told = asked.clone();
        (Self { asked, wait }, told)
    }
}

#[async_trait::async_trait]
impl Inference for Slow {
    async fn complete(
        &self,
        input: InferenceInput,
        context: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        self.asked.notify_one();
        sleep(self.wait).await;
        Scripted::new([say("Hello!")])
            .complete(input, context)
            .await
    }
}

const FOR_GOOD: Duration = Duration::from_secs(3600);

#[tokio::test]
async fn a_run_the_hub_offers_is_completed_under_the_name_the_hub_gives() {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let model = Scripted::new([call_tool("echo", json!({ "text": "Hi" })), say("Hello!")]);
    let (worker, heard) = worker(&endpoint, model);
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    hub.until("/ports/lease/release", 1).await;
    stop.cancel();
    ended(working).await.unwrap();
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Completed);
    let log = ReadRequest::new(id("run-1"));
    let log = json!(hub.stores.log.read(log).await.unwrap());
    // No access port was given: a worker allows every tool, as a runtime does.
    assert!(log.to_string().contains("tools.run"), "{log}");
    for event in &log.as_array().unwrap()[1..] {
        assert_eq!(event["actor"]["executorId"], "worker-7");
    }
    assert_eq!(heard.all(), []);
}

#[tokio::test]
async fn a_run_its_new_code_does_not_fit_is_told_once_with_how_to_free_it() {
    use crate::{Flow, SignalName, Workflow};

    async fn before(flow: Flow, _: Value) -> Result<Value, Failure> {
        flow.signal(SignalName::new("paid")).await
    }
    async fn after(flow: Flow, _: Value) -> Result<Value, Failure> {
        flow.signal(SignalName::new("shipped")).await
    }
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0 | 2 | 4) => offer(&["run-1"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let before = Workflow::new("a", "1", before);
    let after = Workflow::new("a", "1", after);
    let mut told = Vec::new();
    // The third worker finds it parked, which is no news.
    for (nth, flow) in [(1, before), (2, after.clone()), (3, after)] {
        let heard = Heard::default();
        let told_to = heard.clone();
        let ports = HttpPorts::builder(&endpoint, "a-token").build().unwrap();
        let worker = Worker::builder(ports)
            .director(flow)
            .on_problem(move |run_id, why| {
                let why = why.downcast_ref::<RunParked>().expect("it is parked");
                assert_eq!(why.0.code(), Some(crate::workflow::CHANGED));
                let run_id = run_id.map(ToString::to_string);
                told_to.0.lock().unwrap().push((run_id, why.to_string()));
            });
        let stop = CancellationToken::new();
        let working = work(worker, &stop);
        hub.until("/ports/lease/release", nth).await;
        hub.until("/work/claim", 2 * nth).await;
        stop.cancel();
        ended(working).await.unwrap();
        told.push(heard.all());
        let data = json!({ "inputId": format!("i-{nth}"), "signalId": format!("s-{nth}"),
            "signalName": "other", "payload": null });
        let input = json!({ "kind": "input.signal", "data": data });
        let going = CancellationToken::new();
        let (node, run) = (hub.node(), id("run-1"));
        let pushed = node.push_input(&run, input, None, &going);
        pushed.await.unwrap();
    }
    assert!(told[0].is_empty() && told[2].is_empty(), "{told:?}");
    let [(run_id, why)] = &told[1][..] else {
        panic!("{told:?}")
    };
    assert_eq!(run_id.as_deref(), Some("run-1"));
    assert!(why.contains("no longer comes to step paid") || why.contains("begins step shipped"));
    assert!(
        why.contains(".previous(..)") && why.contains("approve"),
        "{why}"
    );
}

#[tokio::test]
async fn what_landed_as_a_call_was_cancelled_reaches_the_hub() {
    let (hub, endpoint) = one_run().await;
    let begun = Arc::new(Notify::new());
    let begins = begun.clone();
    let deaf = move |_| {
        let begins = begins.clone();
        async move {
            begins.notify_one();
            sleep(Duration::from_millis(300)).await;
            Ok::<_, Failure>("it landed")
        }
    };
    let land = Tool::with_shape("land", "", Shape::object(), deaf);
    let ports = HttpPorts::builder(&endpoint, "a-token").build().unwrap();
    let worker = Worker::builder(ports)
        .director(Agent::new("a").tool(land))
        .inference(Scripted::new([call_tool("land", json!({}))]));
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    soon(begun.notified()).await;
    let cancel = json!({ "kind": "input.cancel", "data": { "inputId": "stop-1", "reason": "enough", "origin": "operator" } });
    let going = CancellationToken::new();
    let (node, run_id) = (hub.node(), id("run-1"));
    let pushed = node.push_input(&run_id, cancel, None, &going);
    pushed.await.unwrap();
    hub.until("/ports/lease/release", 1).await;
    stop.cancel();
    ended(working).await.unwrap();
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Cancelled);
    let log = ReadRequest::new(id("run-1"));
    let log = json!(hub.stores.log.read(log).await.unwrap());
    let kinds: Vec<_> = log.as_array().unwrap().iter().collect();
    let last = kinds.last().unwrap();
    assert_eq!(last["kind"], "outcome.tools.run", "{log}");
    assert!(last.to_string().contains("it landed"), "{last}");
}

/// A director that decides nothing.
struct Held(&'static str, &'static str, Vec<Arc<dyn Director>>);

impl Director for Held {
    fn director_ref(&self) -> &str {
        self.0
    }

    fn hash(&self) -> &str {
        self.1
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.2
    }

    fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
        Ok(Vec::new())
    }
}

fn parent(hash: &'static str, child: &'static str, grandchild: &'static str) -> Held {
    let grandchild = Arc::new(Held("grandchild", grandchild, Vec::new()));
    let child = Arc::new(Held("child", child, vec![grandchild]));
    Held("parent", hash, vec![child])
}

#[tokio::test]
async fn it_claims_for_every_director_a_run_may_reach_kept_versions_included() {
    let (hub, endpoint) = Hub::start(|_, _| Stored).await;
    let ports = HttpPorts::builder(endpoint, "a-token").build().unwrap();
    let worker = Worker::builder(ports)
        .director(parent("2", "2", "1"))
        .previous(parent("1", "1", "1"))
        .concurrency(3);
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    hub.until("/work/claim", 1).await;
    stop.cancel();
    ended(working).await.unwrap();
    let mut claim = hub.asked("/work/claim").remove(0);
    for held in ["directors", "previous"] {
        let held = claim[held].as_array_mut().unwrap();
        held.sort_by_key(|director| director["ref"].to_string());
    }
    let expected = json!({
        "format": 1,
        "max": 3,
        "waitMs": 20_000,
        "directors": [
            { "ref": "child", "hash": "2" },
            { "ref": "grandchild", "hash": "1" },
            { "ref": "parent", "hash": "2" },
        ],
        "previous": [
            { "ref": "child", "hash": "1" },
            { "ref": "grandchild", "hash": "1" },
            { "ref": "parent", "hash": "1" },
        ],
    });
    assert_eq!(claim, expected);
}

#[tokio::test]
async fn a_refused_run_is_not_taken_again() {
    let (hub, endpoint) = Hub::start(|path, _| match path {
        "/work/claim" => offer(&["run-1"]),
        // An event of a format this crate does not read.
        "/ports/log-store/read" => Said(200, json!([{ "v": 2, "seq": 1 }])),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let (worker, heard) = worker(&endpoint, Scripted::default());
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    sleep(Duration::from_millis(700)).await;
    stop.cancel();
    ended(working).await.unwrap();
    let claims = hub.asked("/work/claim");
    assert!(claims.len() > 2, "{claims:?}");
    assert!(claims.len() < 20, "it claims without a pause");
    assert_eq!(claims[0]["waitMs"], 20_000);
    assert_eq!(claims[0]["max"], 8);
    assert_eq!(hub.asked("/ports/log-store/read").len(), 1);
    assert_eq!(hub.asked("/ports/log-store/append").len(), 0);
    let heard = heard.all();
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0].0.as_deref(), Some("run-1"));
    let said = &heard[0].1;
    assert!(said.starts_with("refused (unsupported-format): "), "{said}");
}

#[tokio::test]
async fn a_run_that_did_not_get_on_is_told_and_tried_again_after_a_pause() {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", _) => offer(&["run-1"]),
        // Busy at first, which is no problem; then a store that fails.
        ("/ports/lease/acquire", 0) => Said(200, json!({ "ok": false, "heldBy": "other" })),
        ("/ports/log-store/read", 0) => refusal(500, "the disk is gone"),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let (worker, heard) = worker(&endpoint, Scripted::new(["Hello!"]));
    let (stop, begun) = (CancellationToken::new(), Instant::now());
    let working = work(worker, &stop);
    hub.until("/ports/lease/acquire", 3).await;
    assert!(begun.elapsed() >= BACKOFF * 2, "{:?}", begun.elapsed());
    hub.until("/ports/lease/release", 2).await;
    stop.cancel();
    ended(working).await.unwrap();
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Completed);
    let heard = heard.all();
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0].0.as_deref(), Some("run-1"));
    assert!(heard[0].1.contains("the disk is gone"), "{heard:?}");
}

#[tokio::test]
async fn it_executes_no_more_runs_at_once_than_it_was_told_to() {
    let (hub, endpoint) = Hub::start(|path, _| match path {
        "/work/claim" => offer(&["run-1", "run-2"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    hub.run("run-2").await;
    let (model, asked) = Slow::new(Duration::from_millis(400));
    let (worker, _) = worker(&endpoint, model);
    let stop = CancellationToken::new();
    let working = work(worker.concurrency(1), &stop);
    soon(asked.notified()).await;
    sleep(Duration::from_millis(200)).await;
    let claims = hub.asked("/work/claim");
    assert_eq!(claims.len(), 1, "a full worker claims nothing");
    assert_eq!(claims[0]["max"], 1);
    assert_eq!(hub.asked("/ports/lease/acquire").len(), 1);
    // The first run is over: there is room for another.
    hub.until("/work/claim", 2).await;
    stop.cancel();
    ended(working).await.unwrap();
}

#[tokio::test]
async fn a_token_the_hub_refuses_ends_it_with_what_to_fix() {
    let (hub, endpoint) = Hub::start(|path, _| match path {
        "/work/identity" => refusal(401, "no such token"),
        _ => Stored,
    })
    .await;
    let (worker, heard) = worker(&endpoint, Scripted::default());
    let why = ended(work(worker, &CancellationToken::new())).await;
    let why = why.unwrap_err();
    assert_eq!(why.kind(), PortErrorKind::Refused);
    let at = endpoint.trim_end_matches('/');
    let said = format!("the hub at {at} refused this worker's token (401): no such token");
    assert_eq!(why.message(), said);
    let remote = why.source().unwrap().downcast_ref::<RemoteError>();
    assert_eq!(remote.unwrap().status, 401);
    assert_eq!(hub.asked("/work/claim").len(), 0);
    assert_eq!(heard.all(), []);
}

#[tokio::test]
async fn a_server_that_is_no_hub_is_said_to_be_none() {
    let (_, endpoint) = Hub::start(|_, _| Said(404, json!("not here"))).await;
    let (worker, _) = worker(&endpoint, Scripted::default());
    let why = ended(work(worker, &CancellationToken::new())).await;
    let why = why.unwrap_err().to_string();
    let said = "refused this worker (404): not a hub's answer, so check the endpoint";
    assert!(why.ends_with(said), "{why}");
}

#[tokio::test]
async fn a_worker_refused_while_it_works_lets_its_runs_end_first() {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        ("/work/claim", _) => refusal(403, "revoked"),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let (model, _) = Slow::new(Duration::from_millis(300));
    let (worker, _) = worker(&endpoint, model);
    let why = ended(work(worker, &CancellationToken::new())).await;
    let why = why.unwrap_err().to_string();
    assert!(why.ends_with("refused this worker (403): revoked"), "{why}");
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Completed);
}

#[tokio::test]
async fn a_hub_that_does_not_answer_is_asked_again_ever_more_slowly() {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/identity", 0) => refusal(503, "starting"),
        ("/work/identity", 1) => refusal(429, "too many"),
        ("/work/claim", 0) => refusal(500, "the disk is gone"),
        _ => Stored,
    })
    .await;
    let (worker, heard) = worker(&endpoint, Scripted::default());
    let (stop, begun) = (CancellationToken::new(), Instant::now());
    let working = work(worker, &stop);
    hub.until("/work/claim", 1).await;
    assert!(begun.elapsed() >= BACKOFF * 3, "{:?}", begun.elapsed());
    hub.until("/work/claim", 2).await;
    stop.cancel();
    ended(working).await.unwrap();
    let heard = heard.all();
    let said = [
        "/work/identity answered 503: refused: starting",
        "/work/identity answered 429: refused: too many",
        "/work/claim answered 500: refused: the disk is gone",
    ];
    assert_eq!(heard, said.map(|said| (None, said.to_string())));
}

#[tokio::test]
async fn it_can_be_stopped_while_the_hub_cannot_be_reached() {
    // A port that was free a moment ago: nothing answers there.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let (worker, heard) = worker(&endpoint, Scripted::default());
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    soon(async {
        while heard.all().is_empty() {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    stop.cancel();
    ended(working).await.unwrap();
    assert_eq!(heard.all()[0].0, None);
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_stays_away_is_asked_every_five_seconds_in_the_end() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    // The paused clock runs through whatever time a connection is given.
    let hub = HttpPorts::builder(endpoint, "a-token").connect_timeout(Duration::from_millis(1));
    let (told, mut hears) = tokio::sync::mpsc::unbounded_channel();
    let worker = Worker::builder(hub.build().unwrap())
        .director(Agent::new("a"))
        .inference(Scripted::default())
        .on_problem(move |_, _| told.send(Instant::now()).unwrap());
    let working = work(worker, &CancellationToken::new());
    let mut waits = Vec::new();
    let mut last = hears.recv().await.unwrap();
    for _ in 0..8 {
        let next = hears.recv().await.unwrap();
        waits.push((next - last).as_millis() / 10 * 10);
        last = next;
    }
    working.abort();
    assert_eq!(waits, [250, 500, 1000, 2000, 4000, 5000, 5000, 5000]);
}

#[tokio::test]
async fn a_stop_does_not_wait_for_the_claim_the_hub_holds() {
    let (hub, endpoint) = Hub::start(|_, _| Stored).await;
    let (worker, heard) = worker(&endpoint, Scripted::default());
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    hub.until("/work/claim", 1).await;
    let stopped = Instant::now();
    stop.cancel();
    ended(working).await.unwrap();
    assert!(stopped.elapsed() < Duration::from_secs(1));
    assert_eq!(heard.all(), []);
}

/// A hub that offers `run-1` once.
async fn one_run() -> (Arc<Hub>, String) {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    (hub, endpoint)
}

#[tokio::test]
async fn a_stopped_worker_lets_its_runs_end() {
    let (hub, endpoint) = one_run().await;
    let (model, asked) = Slow::new(Duration::from_millis(300));
    let (worker, _) = worker(&endpoint, model);
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    soon(asked.notified()).await;
    stop.cancel();
    ended(working).await.unwrap();
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Completed);
}

#[tokio::test]
async fn a_run_that_outlasts_the_drain_is_halted_and_its_lease_given_back() {
    let (hub, endpoint) = one_run().await;
    let (model, asked) = Slow::new(FOR_GOOD);
    let (worker, heard) = worker(&endpoint, model);
    let stop = CancellationToken::new();
    let working = work(worker.drain(Duration::from_millis(50)), &stop);
    soon(asked.notified()).await;
    assert_eq!(hub.asked("/ports/lease/release").len(), 0);
    stop.cancel();
    ended(working).await.unwrap();
    assert_eq!(hub.asked("/ports/lease/release").len(), 1);
    let status = hub.state("run-1").await.status.status;
    assert_eq!(status, RunStatus::Running);
    assert_eq!(heard.all(), []);
}

#[test]
fn it_is_debugged_without_its_token() {
    let hub = HttpPorts::builder("https://hub.example.com", "a-token");
    let builder = Worker::builder(hub.build().unwrap())
        .director(parent("2", "2", "1"))
        .previous(parent("1", "1", "1"));
    let made = format!("{builder:?}");
    let built = format!("{:?}", builder.build().unwrap());
    for said in [&made, &built] {
        assert!(said.contains("https://hub.example.com"), "{said}");
        assert!(!said.contains("a-token"), "{said}");
    }
    assert!(built.contains("child@2"), "{built}");
    assert!(built.contains("child@1"), "{built}");
}

#[test]
fn a_worker_of_no_director_is_not_made() {
    let hub = HttpPorts::builder("https://hub.example.com", "a-token");
    let why = Worker::builder(hub.build().unwrap()).build().unwrap_err();
    assert!(matches!(why, BuildError::NoDirector));
}

#[test]
fn a_worker_of_no_runs_at_once_is_not_made() {
    let hub = HttpPorts::builder("https://hub.example.com", "a-token");
    let worker = Worker::builder(hub.build().unwrap()).learns();
    let why = worker.concurrency(0).build().unwrap_err();
    assert_eq!(why.to_string(), "concurrency(0) would run nothing");
}

#[tokio::test]
async fn it_tells_of_what_it_writes_and_where_a_run_failed() {
    use crate::{FailedAt, Failure, Flow, Tool, ToolName, ToolUse, Workflow};

    #[derive(serde::Serialize, serde::Deserialize, crate::Shaped)]
    struct Nothing {}

    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let charges = Workflow::new("a", "1", |flow: Flow, _: Value| async move {
        let charge: ToolName<Nothing, Value> = ToolName::new("charge");
        flow.call_tool(charge, &Nothing {}).await
    });
    let declined = |_: Nothing, _: ToolUse| async {
        Err::<Value, _>(Failure::new("card-declined", "no money on it"))
    };
    let (heard, written) = (Heard::default(), Arc::new(Mutex::new(Vec::new())));
    let (told, writes) = (heard.clone(), written.clone());
    let ports = HttpPorts::builder(&endpoint, "a-token").build().unwrap();
    let worker = Worker::builder(ports)
        .director(charges.tool(Tool::new("charge", "Charges.", declined)))
        .on_event(move |event| {
            writes.lock().unwrap().push(event.seq);
            assert!(event.payload.kind() != "run.failed", "told of {event}");
        })
        .on_problem(move |_, why| {
            let kind = if why.is::<FailedAt>() {
                "failed"
            } else {
                "other"
            };
            let told_of = (Some(kind.to_string()), why.to_string());
            told.0.lock().unwrap().push(told_of);
        });
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    hub.until("/ports/lease/release", 1).await;
    stop.cancel();
    ended(working).await.unwrap();
    let written = written.lock().unwrap().clone();
    // The first is the hub's own: it started the run.
    let all: Vec<u64> = (2..=*written.last().unwrap()).collect();
    assert!(written == all && all.len() > 4, "{written:?}");
    let [(_, panicked), (kind, failed)] = &heard.all()[..] else {
        panic!("{:?}", heard.all())
    };
    assert!(
        panicked.starts_with("on_event panicked: told of "),
        "{panicked}"
    );
    assert_eq!(kind.as_deref(), Some("failed"));
    assert_eq!(
        failed,
        "failed at step charge: card-declined: no money on it"
    );
}

fn names(claim: &Value, held: &str) -> Vec<String> {
    let held = claim[held].as_array().into_iter().flatten();
    let name = |d: &Value| format!("{}@{}", d["ref"], d["hash"]).replace('"', "");
    held.map(name).collect()
}

#[tokio::test]
async fn what_a_worker_is_told_while_a_claim_is_held_is_in_the_next_at_once() {
    let (hub, endpoint) = Hub::start(|_, _| Stored).await;
    let ports = HttpPorts::builder(&endpoint, "a-token").build().unwrap();
    let worker = Worker::builder(ports).learns().build().unwrap();
    let serving = worker.serving();
    let stop = CancellationToken::new();
    let working = tokio::spawn(worker.run_until(stop.clone().cancelled_owned()));
    hub.until("/work/claim", 1).await;
    serving.director(Held("a", "1", vec![])).unwrap();
    hub.until("/work/claim", 2).await;
    serving.director(Held("a", "2", vec![])).unwrap();
    hub.until("/work/claim", 3).await;
    assert!(serving.forget("a", "1"));
    hub.until("/work/claim", 4).await;
    let claims = hub.asked("/work/claim");
    let named = |nth: usize| ["directors", "previous"].map(|held| names(&claims[nth], held));
    assert_eq!(named(0), [vec![], Vec::<String>::new()]);
    assert_eq!(named(1), [vec!["a@1"], vec![]]);
    assert_eq!(named(2), [vec!["a@2"], vec!["a@1"]]);
    assert_eq!(named(3), [vec!["a@2"], vec![]]);
    // Nothing new, so the claim that is held is left to be.
    assert!(!serving.forget("a", "1"));
    sleep(Duration::from_millis(100)).await;
    assert_eq!(hub.asked("/work/claim").len(), 4);
    stop.cancel();
    ended(working).await.unwrap();
}

#[tokio::test]
async fn a_worker_told_before_it_works_claims_once() {
    let (hub, endpoint) = Hub::start(|_, _| Stored).await;
    let ports = HttpPorts::builder(&endpoint, "a-token").build().unwrap();
    let worker = Worker::builder(ports).learns().build().unwrap();
    worker.serving().director(Held("a", "1", vec![])).unwrap();
    assert!(format!("{worker:?}").contains("a@1"));
    let stop = CancellationToken::new();
    let working = tokio::spawn(worker.run_until(stop.clone().cancelled_owned()));
    hub.until("/work/claim", 1).await;
    sleep(Duration::from_millis(100)).await;
    let claims = hub.asked("/work/claim");
    assert_eq!(claims.len(), 1);
    assert_eq!(names(&claims[0], "directors"), ["a@1"]);
    stop.cancel();
    ended(working).await.unwrap();
}

#[tokio::test]
async fn a_worker_without_a_limit_asks_for_a_number_the_hub_can_read() {
    let (hub, endpoint) = Hub::start(|_, _| Stored).await;
    let (worker, _) = worker(&endpoint, Scripted::default());
    let stop = CancellationToken::new();
    let working = work(worker.concurrency(usize::MAX), &stop);
    hub.until("/work/claim", 1).await;
    stop.cancel();
    ended(working).await.unwrap();
    // A hub refuses a claim past 2^53 - 1, which would end the worker.
    assert_eq!(
        hub.asked("/work/claim")[0]["max"],
        9_007_199_254_740_991_u64
    );
}

#[tokio::test]
async fn a_dropped_worker_does_nothing_more_and_keeps_its_leases() {
    let (hub, endpoint) = one_run().await;
    let (model, asked) = Slow::new(FOR_GOOD);
    let (worker, heard) = worker(&endpoint, model);
    let working = work(worker, &CancellationToken::new());
    soon(asked.notified()).await;
    working.abort();
    assert!(soon(working).await.unwrap_err().is_cancelled());
    // What was under way has to reach the hub before it is counted.
    sleep(Duration::from_millis(100)).await;
    let took = hub.took.lock().unwrap().len();
    sleep(Duration::from_millis(500)).await;
    assert_eq!(hub.took.lock().unwrap().len(), took);
    assert_eq!(hub.asked("/ports/lease/release").len(), 0);
    assert_eq!(heard.all(), []);
}

/// Stops a worker, whose leases are of a second, that has a run under way at
/// a hub which answers `silent` no more. It must end all the same.
async fn stopped_at_a_hub_silent_on(silent: &'static str) {
    let (hub, endpoint) = Hub::start(move |path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        // The fence is appended first.
        ("/ports/log-store/append", 0) if silent == "/ports/log-store/append" => Stored,
        _ if path == silent => Silent,
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    let (worker, _) = worker(&endpoint, Scripted::new(["Hello!"]));
    let mut worker = worker.drain(Duration::from_millis(50)).build().unwrap();
    worker.executor = worker.executor.lease_ttl(Duration::from_secs(1));
    let stop = CancellationToken::new();
    let working = tokio::spawn(worker.run_until(stop.clone().cancelled_owned()));
    hub.until(silent, 1).await;
    let stopped = Instant::now();
    stop.cancel();
    ended(working).await.unwrap();
    let took = stopped.elapsed();
    assert!(took < Duration::from_millis(1500), "{silent}: {took:?}");
}

#[tokio::test]
async fn a_silent_hub_holds_a_stopped_worker_for_no_more_than_a_lease() {
    for silent in [
        "/ports/log-store/read",
        "/ports/lease/acquire",
        "/ports/log-store/append",
        "/ports/inbox/pull",
        "/ports/lease/release",
    ] {
        stopped_at_a_hub_silent_on(silent).await;
    }
}

#[tokio::test]
async fn a_run_whose_code_panics_is_told_and_takes_no_other_down() {
    let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
        ("/work/claim", 0) => offer(&["run-1"]),
        ("/work/claim", 1) => offer(&["run-2"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    hub.run("run-2").await;
    let (worker, heard) = worker(&endpoint, Scripted::new(["Hello!"]));
    let broken = std::sync::atomic::AtomicBool::new(true);
    let clock = crate::time::system_clock();
    let worker = worker.concurrency(1).clock(Arc::new(move || {
        let broken = broken.swap(false, std::sync::atomic::Ordering::Relaxed);
        assert!(!broken, "the clock is broken");
        clock()
    }));
    let stop = CancellationToken::new();
    let working = work(worker, &stop);
    soon(async {
        while hub.state("run-2").await.status.status != RunStatus::Completed {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    stop.cancel();
    ended(working).await.unwrap();
    let heard = heard.all();
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0].0.as_deref(), Some("run-1"));
    assert!(heard[0].1.contains("the clock is broken"), "{heard:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_worker_stopped_at_any_moment_leaves_no_run_to_wait_for() {
    const RUNS: [&str; 6] = ["r-1", "r-2", "r-3", "r-4", "r-5", "r-6"];
    for after in 0..40 {
        let (hub, endpoint) = Hub::start(|path, nth| match (path, nth) {
            ("/work/claim", 0) => offer(&RUNS),
            _ => Stored,
        })
        .await;
        for run_id in RUNS {
            hub.run(run_id).await;
        }
        let (model, _) = Slow::new(Duration::from_millis(5));
        let (worker, heard) = worker(&endpoint, model);
        let stop = CancellationToken::new();
        let working = work(worker.concurrency(3).drain(Duration::ZERO), &stop);
        sleep(Duration::from_millis(after)).await;
        stop.cancel();
        ended(working).await.unwrap();
        assert_eq!(heard.all(), [], "stopped after {after} ms");
        for run_id in RUNS {
            // Nobody's, or the next worker would wait for it to run out.
            let ttl_ms = std::num::NonZeroU64::new(1000).unwrap();
            let acquire = crate::ports::AcquireRequest {
                run_id: id(run_id),
                executor_id: Name::new("next").unwrap(),
                ttl_ms,
            };
            let taken = hub.stores.lease.acquire(acquire).await.unwrap();
            let free = matches!(taken, crate::ports::AcquireResult::Acquired { .. });
            assert!(free, "{run_id} is held, stopped after {after} ms");
        }
    }
}

/// Run again in a process of its own, whose stderr nobody reads.
#[test]
fn a_problem_nobody_can_be_told_of_is_no_panic() {
    const ALONE: &str = "CORBITS_TEST_CLOSED_STDERR";
    if std::env::var_os(ALONE).is_some() {
        return say_on_stderr(None, &PortError::new("the hub is away"));
    }
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let name = "worker::tests::a_problem_nobody_can_be_told_of_is_no_panic";
    let alone = std::process::Command::new(std::env::current_exe().unwrap())
        .args([name, "--exact", "--nocapture"])
        .env(ALONE, "1")
        .stderr(writer)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&alone.stdout);
    assert!(said.contains("1 passed"), "{said}");
}
