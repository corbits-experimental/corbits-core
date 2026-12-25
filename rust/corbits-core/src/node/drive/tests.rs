//! The node over stores that fail, lose an answer or never give one.

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;

use super::*;
use crate::blobs::bytes::listing_bytes;
use crate::blobs::store::{BlobBody, BlobPart, Deleting, MemoryBlobs, PutResult};
use crate::event::decision::{BytesRef, ValueRef};
use crate::event::{Event, IsoTime};
use crate::node::duties::StartDuty;
use crate::node::start::StartResult;
use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use crate::ports::*;

/// What becomes of a call a store takes.
#[derive(Clone, Copy)]
enum Fault {
    /// It is not made.
    Fails,
    /// It is made, and its answer lost.
    Lost,
    /// It is made, and never answered.
    Hangs,
    /// It is made, and answered late.
    Late,
}

/// Stores under one roof, some of whose calls go wrong.
#[derive(Default)]
struct Stores {
    log: MemoryLogStore,
    lease: MemoryLease,
    inbox: MemoryInbox,
    blobs: MemoryBlobs,
    faults: Mutex<HashMap<String, Fault>>,
    reads: Mutex<Vec<(Id, u64)>>,
}

impl Stores {
    fn break_call(&self, call: &str, fault: Fault) {
        self.faults.lock().unwrap().insert(call.into(), fault);
    }

    fn mend(&self) {
        self.faults.lock().unwrap().clear();
    }

    async fn through<T>(&self, call: &str, made: impl Future<Output = T>) -> PortCall<T> {
        let fault = self.faults.lock().unwrap().get(call).copied();
        let lost = || PortError::new(format!("{call} went wrong"));
        if matches!(fault, Some(Fault::Fails)) {
            return Err(lost());
        }
        let answer = made.await;
        match fault {
            Some(Fault::Lost) => Err(lost()),
            Some(Fault::Hangs) => std::future::pending().await,
            Some(Fault::Late) => {
                tokio::time::sleep(Duration::from_millis(50)).await;
                Ok(answer)
            }
            Some(Fault::Fails) | None => Ok(answer),
        }
    }
}

#[async_trait]
impl LogStore for Stores {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let what = if req.events.is_empty() {
            "fence"
        } else {
            "append"
        };
        let call = format!("{what} {}", req.run_id);
        self.through(&call, self.log.append(req)).await?
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        let from = req.from_seq.map_or(1, NonZeroU64::get);
        self.reads.lock().unwrap().push((req.run_id.clone(), from));
        self.through("read", self.log.read(req)).await?
    }
}

#[async_trait]
impl NodeLog for Stores {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.through("head", self.log.head(run_id)).await?
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        NodeLog::delete(&self.log, run_id).await
    }
}

#[async_trait]
impl Lease for Stores {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.through("acquire", self.lease.acquire(req)).await?
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.lease.renew(req).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        self.through("release", self.lease.release(req)).await?
    }
}

#[async_trait]
impl NodeLease for Stores {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        self.lease.abandoned(req).await
    }

    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        self.lease.holder(run_id).await
    }

    fn listen(&self) -> Listening<'_> {
        NodeLease::listen(&self.lease)
    }
}

#[async_trait]
impl Inbox for Stores {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.inbox.pull(req).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.inbox.ack(req).await
    }
}

#[async_trait]
impl NodeInbox for Stores {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), Failure>> {
        self.through("push", self.inbox.push(run_id, input, not_before))
            .await?
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        self.inbox.waiting(req).await
    }

    fn listen(&self) -> Listening<'_> {
        NodeInbox::listen(&self.inbox)
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        NodeInbox::delete(&self.inbox, run_id).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        NodeInbox::close(&self.inbox, run_id).await
    }
}

#[async_trait]
impl BlobStore for Stores {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        self.blobs.put(run_id, size, bytes).await
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        self.blobs.get(run_id, blob, part).await
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        self.blobs.stat(run_id, blobs).await
    }

    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()> {
        let deleted = BlobStore::delete(&self.blobs, run_id, what);
        self.through("blobs.delete", deleted).await?
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        BlobStore::close(&self.blobs, run_id).await
    }
}

fn id(value: &str) -> Id {
    Id::new(value).unwrap()
}

fn never() -> CancellationToken {
    CancellationToken::new()
}

fn node() -> (Arc<Stores>, Node) {
    let stores = Arc::new(Stores::default());
    let blobs: Arc<dyn BlobStore> = stores.clone();
    let node = Node::new(
        Name::new("node").unwrap(),
        stores.clone(),
        stores.clone(),
        stores.clone(),
        Some(blobs),
    );
    (stores, node)
}

fn duty(run_id: &str) -> StartDuty {
    let started = json!({
        "directorRef": "demo", "trigger": { "type": "manual", "payload": "go" },
    });
    StartDuty {
        run_id: id(run_id),
        started: serde_json::from_value(started).unwrap(),
    }
}

impl Stores {
    /// Whether an executor would be offered the run.
    async fn offered(&self, run_id: &str) -> bool {
        let all: WaitingRequest = serde_json::from_value(json!({ "limit": 10 })).unwrap();
        let runs = self.lease.abandoned(all).await.unwrap();
        runs.iter().any(|run| run.run_id == id(run_id))
    }

    async fn queued(&self, run_id: &str) -> Vec<String> {
        let req = PullRequest::new(id(run_id), NonZeroU64::new(100).unwrap());
        let inputs = self.inbox.pull(req).await.unwrap();
        inputs.iter().map(NewInput::kind).map(Into::into).collect()
    }

    /// Appends as the run's executor does, and leaves it unfinished.
    async fn lead(&self, run_id: &str, drafts: &[Value]) {
        let run_id = id(run_id);
        let acquire = AcquireRequest {
            run_id: run_id.clone(),
            executor_id: Name::new("worker").unwrap(),
            ttl_ms: NonZeroU64::new(5_000).unwrap(),
        };
        let AcquireResult::Acquired { lease, .. } = self.lease.acquire(acquire).await.unwrap()
        else {
            panic!("{run_id} is held");
        };
        let head = self.log.head(&run_id).await.unwrap();
        let events = drafts.iter().enumerate().map(|(i, draft)| {
            let mut event = listing_bytes(draft.clone());
            event["v"] = json!(FORMAT);
            event["runId"] = json!(run_id);
            event["id"] = json!(format!("w{head}-{i}"));
            event["at"] = json!("2026-01-01T00:00:00.000Z");
            event["actor"] = json!({ "executorId": "worker", "lease": lease });
            event
        });
        let append = AppendRequest {
            run_id: run_id.clone(),
            expected_seq: Some(head),
            lease,
            events: events_of(events).unwrap(),
        };
        let appended = self.log.append(append).await.unwrap();
        assert!(matches!(appended, AppendResult::Ok { .. }));
        let release = ReleaseRequest {
            run_id,
            lease,
            unfinished: true,
            retire: false,
        };
        self.lease.release(release).await.unwrap();
    }
}

fn spawned(child: &str, bound: Option<u64>) -> Value {
    let data = object([
        ("childRunId", Some(json!(child))),
        ("directorRef", Some(json!("demo"))),
        ("input", Some(json!({ "ref": "text:in" }))),
        ("scheduleToStartMs", bound.map(|bound| json!(bound))),
    ]);
    json!({ "kind": "child.spawned", "data": data })
}

fn refused(error: &NodeError) -> &str {
    match error {
        NodeError::Refused(failure) => failure.code().unwrap_or_default(),
        other => panic!("not refused: {other}"),
    }
}

#[test]
fn an_id_is_a_random_uuid() {
    let made = random_id();
    let parts: Vec<&str> = made.split('-').collect();
    let lengths: Vec<usize> = parts.iter().map(|part| part.len()).collect();
    assert_eq!(lengths, [8, 4, 4, 4, 12]);
    assert!(parts[2].starts_with('4') && parts[3].starts_with(['8', '9', 'a', 'b']));
    assert_ne!(made, random_id());
}

#[tokio::test]
async fn a_start_whose_answer_was_lost_leaves_its_run_on_offer() {
    let (stores, node) = node();
    stores.break_call("append run-1", Fault::Lost);
    assert!(node.start_duty(&duty("run-1"), &never()).await.is_err());
    assert!(stores.offered("run-1").await);
    stores.mend();
    let again = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    assert_eq!(again, StartResult::Exists);
}

#[tokio::test]
async fn a_repeated_start_that_fails_takes_no_run_off_offer() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    stores.break_call("head", Fault::Fails);
    assert!(node.start_duty(&duty("run-1"), &never()).await.is_err());
    assert!(stores.offered("run-1").await);
}

#[tokio::test]
async fn a_dropped_operation_gives_its_lease_back() {
    let (stores, node) = node();
    stores.break_call("head", Fault::Hangs);
    let start = duty("run-1");
    let dropped =
        tokio::time::timeout(Duration::from_millis(20), node.start_duty(&start, &never())).await;
    assert!(dropped.is_err());
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(stores.lease.holder(&id("run-1")).await.unwrap(), None);
}

#[tokio::test]
async fn a_lease_granted_after_the_caller_stopped_is_given_back() {
    let (stores, node) = node();
    stores.break_call("acquire", Fault::Late);
    let stop = never();
    let start = duty("run-1");
    let (started, ()) = tokio::join!(node.start_duty(&start, &stop), async {
        tokio::time::sleep(Duration::from_millis(10)).await;
        stop.cancel();
    });
    assert!(matches!(started, Err(NodeError::Aborted)));
    assert!(stores.lease.holder(&id("run-1")).await.unwrap().is_some());
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(stores.lease.holder(&id("run-1")).await.unwrap(), None);
}

#[tokio::test]
async fn a_removal_refused_leaves_a_live_run_on_offer() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    for what in [Removal::Run, Removal::Values { principal: None }] {
        let refusal = node.remove(&id("run-1"), &what, &never()).await;
        assert_eq!(refused(&refusal.unwrap_err()), "run-live");
        assert!(stores.offered("run-1").await, "{what:?}");
    }
    let swept = node.remove(&id("run-1"), &Removal::Unnamed, &never()).await;
    swept.unwrap();
    assert!(stores.offered("run-1").await);
}

#[tokio::test]
async fn a_child_that_does_not_start_holds_back_no_other_duty() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    let timer = json!({
        "kind": "timer.set", "data": { "timerId": "t1", "at": "2026-01-01T00:00:00.000Z" },
    });
    let events = [spawned("bad", None), spawned("good", None), timer];
    stores.lead("parent", &events).await;
    stores.break_call("append bad", Fault::Fails);
    let served = node.serve_duties(&id("parent"), None, &never()).await;
    assert!(matches!(served, Err(NodeError::Port(_))));
    assert_eq!(stores.queued("parent").await, ["input.timer"]);
    assert_eq!(stores.log.head(&id("good")).await.unwrap(), 1);
}

#[tokio::test]
async fn a_child_that_can_never_start_is_told_of() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    let _ = node.start_duty(&duty("child"), &never()).await.unwrap();
    stores
        .lead("child", &[json!({ "kind": "run.cancelled", "data": {} })])
        .await;
    let removed = node.remove(&id("child"), &Removal::Run, &never()).await;
    removed.unwrap();
    stores.lead("parent", &[spawned("child", None)]).await;
    let served = node.serve_duties(&id("parent"), None, &never()).await;
    let served = served.unwrap();
    assert_eq!(served.not_started, [(id("child"), StartResult::Deleted)]);
}

/// A parent whose child ended with bytes in its output.
async fn ended_with_bytes(stores: &Stores, node: &Node) {
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    stores.lead("parent", &[spawned("child", None)]).await;
    let served = node.serve_duties(&id("parent"), None, &never()).await;
    served.unwrap();
    let put = stores.blobs.put(&id("child"), None, b"an image").await;
    let put = put.unwrap();
    let bytes = json!({ "blob": put.blob, "mediaType": "image/png", "size": put.size });
    let output = json!({ "ref": format!("json:{bytes}") });
    let completed = json!({ "kind": "run.completed", "data": { "output": output } });
    stores.lead("child", &[completed]).await;
}

#[tokio::test]
async fn a_push_done_twice_copies_its_bytes_once() {
    let (stores, node) = node();
    ended_with_bytes(&stores, &node).await;
    for _ in 0..3 {
        let served = node.serve_duties(&id("child"), None, &never()).await;
        served.unwrap();
        assert_eq!(stores.blobs.count(&id("parent")), 1);
    }
    assert_eq!(stores.queued("parent").await, ["input.childEnded"]);
}

#[tokio::test]
async fn a_push_not_sent_leaves_no_copy_and_one_not_answered_does() {
    let (stores, node) = node();
    ended_with_bytes(&stores, &node).await;
    NodeInbox::close(&stores.inbox, &id("parent"))
        .await
        .unwrap();
    let served = node.serve_duties(&id("child"), None, &never()).await;
    served.unwrap();
    assert_eq!(stores.blobs.count(&id("parent")), 0);

    let (stores, node) = self::node();
    ended_with_bytes(&stores, &node).await;
    stores.break_call("push", Fault::Lost);
    let served = node.serve_duties(&id("child"), None, &never()).await;
    assert!(served.is_err());
    assert_eq!(stores.blobs.count(&id("parent")), 1);
}

#[tokio::test]
async fn a_start_answered_busy_takes_back_what_it_put_and_nothing_else() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    let run_id = id("run-1");
    let other = stores.blobs.put(&run_id, None, b"of another").await;
    let other = [other.unwrap().blob];
    // Another executor holds a newer lease, which the lease store lost.
    let newer = AppendRequest::fence(run_id.clone(), 9);
    let fenced = stores.log.append(newer).await.unwrap();
    assert!(matches!(fenced, AppendResult::Ok { .. }));

    let started = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    assert_eq!(started, StartResult::Busy);
    assert_eq!(stores.blobs.count(&run_id), 1);
    let sizes = stores.blobs.stat(&run_id, &other).await.unwrap();
    assert_eq!(sizes, [Some(10)]);

    // What was put stays when it cannot be deleted: the caller hears of it,
    // once the lease went back.
    stores.break_call("blobs.delete", Fault::Fails);
    let started = node.start_duty(&duty("run-1"), &never()).await;
    assert!(matches!(started, Err(NodeError::Port(_))));
    assert_eq!(stores.blobs.count(&run_id), 2);
    assert_eq!(stores.lease.holder(&run_id).await.unwrap(), None);
}

#[tokio::test]
async fn an_input_pushed_twice_is_spilled_once() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    let _ = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    let input = json!({ "kind": "input.signal", "data": {
        "inputId": "i1", "signalName": "note", "signalId": "i1", "payload": "a value",
    } });
    let mut pushed = Vec::new();
    for _ in 0..2 {
        let push = node
            .push_input(&id("run-1"), input.clone(), None, &never())
            .await;
        pushed.push(push.unwrap());
    }
    assert_eq!(pushed[0], pushed[1]);
    // The start's payload, and the input's.
    assert_eq!(stores.blobs.count(&id("run-1")), 2);
}

#[tokio::test]
async fn a_run_ended_unserved_is_heard_of_by_its_parent() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    stores.lead("parent", &[spawned("child", Some(1))]).await;
    let served = node.serve_duties(&id("parent"), None, &never()).await;
    served.unwrap();
    tokio::time::sleep(Duration::from_millis(10)).await;
    stores.break_call("push", Fault::Fails);
    assert!(node.settle(&id("child"), &never()).await.is_err());
    assert!(stores.offered("child").await);

    stores.mend();
    let served = node.serve_duties(&id("child"), None, &never()).await;
    served.unwrap();
    assert_eq!(stores.queued("parent").await, ["input.childEnded"]);

    let (stores, node) = self::node();
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    stores.lead("parent", &[spawned("child", Some(1))]).await;
    let served = node.serve_duties(&id("parent"), None, &never()).await;
    served.unwrap();
    tokio::time::sleep(Duration::from_millis(10)).await;
    let look = node.settle(&id("child"), &never()).await.unwrap();
    assert!(look.ended);
    assert_eq!(stores.queued("parent").await, ["input.childEnded"]);
    assert!(!stores.offered("child").await);
}

#[tokio::test]
async fn a_queued_cancel_that_is_none_does_not_keep_a_run_from_ending() {
    let (stores, node) = node();
    let mut start = duty("run-1");
    start.started.schedule_to_start_ms = std::num::NonZeroU64::new(1);
    let _ = node.start_duty(&start, &never()).await.unwrap();
    let cancel = json!({ "kind": "input.cancel", "data": {
        "inputId": "c1", "origin": "operator", "reason": "enough", "principal": "",
    } });
    let cancel = NewInput::new(cancel).unwrap();
    let pushed = stores.inbox.push(&id("run-1"), cancel, None).await;
    pushed.unwrap().unwrap();
    tokio::time::sleep(Duration::from_millis(10)).await;
    assert!(node.settle(&id("run-1"), &never()).await.unwrap().ended);
    let state = node.state(&id("run-1"), &never()).await.unwrap();
    assert_eq!(state.head, 3);
    assert!(stores.queued("run-1").await.is_empty());
}

#[tokio::test]
async fn a_fork_copies_no_bytes_the_log_says_are_erased() {
    let (stores, node) = node();
    let put = stores.blobs.put(&id("run-1"), None, b"a secret").await;
    let put = put.unwrap();
    let bytes = json!({ "blob": put.blob, "mediaType": "text/plain", "size": put.size });
    let started = json!({
        "directorRef": "demo", "trigger": { "type": "manual", "payload": bytes },
    });
    let started = StartDuty {
        run_id: id("run-1"),
        started: serde_json::from_value(started).unwrap(),
    };
    let started = node.start_duty(&started, &never()).await.unwrap();
    assert_eq!(started, StartResult::Started);
    let end = json!({ "kind": "run.cancelled", "data": {} });
    stores.lead("run-1", &[end]).await;

    let whole = node
        .fork(&id("run-1"), 1, Some(&id("whole")), &never())
        .await;
    whole.unwrap();
    assert_eq!(stores.blobs.count(&id("whole")), 1);

    stores.break_call("blobs.delete", Fault::Fails);
    let blob = crate::event::text::BlobName::new(put.blob).unwrap();
    let what = Removal::Named {
        values: vec![ValueRef::Bytes(BytesRef { blob })],
        principal: None,
    };
    let removed = node.remove(&id("run-1"), &what, &never()).await;
    assert!(matches!(removed, Err(NodeError::Port(_))));
    assert_eq!(stores.blobs.count(&id("run-1")), 1);
    let copy = node
        .fork(&id("run-1"), 1, Some(&id("copy")), &never())
        .await;
    copy.unwrap();
    assert_eq!(stores.blobs.count(&id("copy")), 0);
}

#[tokio::test]
async fn a_requested_start_writes_nothing_only_a_node_writes() {
    let (_stores, node) = node();
    let request = |change: fn(&mut Value)| {
        let mut request = json!({
            "directorRef": "demo", "trigger": { "type": "manual", "payload": "go" },
            "labels": { "tenant": "acme" },
        });
        change(&mut request);
        serde_json::from_value(request).unwrap()
    };
    let wrong: [fn(&mut Value); 4] = [
        |request| {
            request["trigger"] = json!({ "type": "parent", "payload": {
                "parentRunId": "victim", "input": { "ref": "text:in" },
            } });
        },
        |request| request["labels"] = json!({ "run.root": "victim" }),
        |request| request["labels"] = json!({ "a b": "x" }),
        |request| {
            let labels = (0..17).map(|i| (format!("l{i}"), json!("x")));
            request["labels"] = Value::Object(labels.collect());
        },
    ];
    for change in wrong {
        let started = node.start(request(change), &never()).await;
        assert_eq!(refused(&started.unwrap_err()), "invalid-request");
    }
    let run_id = node.start(request(|_| ()), &never()).await.unwrap();
    let state = node.state(&run_id, &never()).await.unwrap();
    assert_eq!(
        json!(state.status.labels),
        json!({ "run.root": run_id, "tenant": "acme" })
    );
    let again = node
        .start(
            request(|request| request["runId"] = json!("taken")),
            &never(),
        )
        .await;
    again.unwrap();
    let again = node
        .start(
            request(|request| request["runId"] = json!("taken")),
            &never(),
        )
        .await;
    assert_eq!(refused(&again.unwrap_err()), "run-exists");
}

#[tokio::test]
async fn a_start_is_measured_with_its_envelope() {
    let stores = Arc::new(Stores::default());
    let node = Node::new(
        Name::new("node").unwrap(),
        stores.clone(),
        stores.clone(),
        stores.clone(),
        None,
    );
    let mut start = duty("run-1");
    let draft = json!({ "kind": "run.started", "data": start.started });
    let rest = crate::json::jcs_bytes(&draft) - "go".len();
    let room = crate::blobs::spill::MAX_EVENT_BYTES - rest;
    start.started.trigger.payload = json!("x".repeat(room));
    let started = node.start_duty(&start, &never()).await.unwrap();
    assert_eq!(started, StartResult::TooLarge);
    assert_eq!(stores.log.head(&id("run-1")).await.unwrap(), 0);
}

#[tokio::test]
async fn a_state_is_read_on_from_where_it_was_left() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    let _ = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    let first = node.state(&id("run-1"), &never()).await.unwrap();
    assert_eq!(
        first
            .status
            .trigger
            .as_ref()
            .map(|trigger| &trigger.payload),
        Some(&json!("go"))
    );
    let timer = json!({ "kind": "timer.set", "data": {
        "timerId": "t1", "at": "2026-01-01T00:00:00.000Z",
    } });
    stores.lead("run-1", &[timer]).await;
    stores.reads.lock().unwrap().clear();
    let state = node.state(&id("run-1"), &never()).await.unwrap();
    assert_eq!((state.head, state.timers.len()), (2, 1));
    assert_eq!(*stores.reads.lock().unwrap(), [(id("run-1"), 1)]);
    node.state(&id("run-1"), &never()).await.unwrap();
    assert_eq!(stores.reads.lock().unwrap().last(), Some(&(id("run-1"), 2)));

    // Another log under the same id is read whole.
    NodeLog::delete(&stores.log, &id("run-1")).await.unwrap();
    assert_eq!(node.state(&id("run-1"), &never()).await.unwrap().head, 0);
}

#[tokio::test]
async fn a_value_lost_is_told_from_one_erased() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    for run in ["erased", "lost"] {
        let _ = node.start_duty(&duty(run), &never()).await.unwrap();
        let end = json!({ "kind": "run.cancelled", "data": {} });
        stores.lead(run, &[end]).await;
    }
    let whole = Removal::Values { principal: None };
    node.remove(&id("erased"), &whole, &never()).await.unwrap();
    let gone = BlobStore::delete(&stores.blobs, &id("lost"), &Deleting::All).await;
    gone.unwrap();
    let lost = |run| {
        let node = node.clone();
        async move { node.lost_values(&id(run), &never()).await.unwrap() }
    };
    assert_eq!(lost("erased").await, []);
    let lost = lost("lost").await;
    assert_eq!(lost.len(), 1);
    assert_eq!((lost[0].seq, &*lost[0].path), (Some(1), "/trigger/payload"));
}

/// What an operation stopped soon after it began comes to.
async fn stopped<T>(
    operation: impl AsyncFnOnce(CancellationToken) -> Result<T, NodeError>,
) -> Result<T, NodeError> {
    let stop = never();
    let work = async {
        let within = tokio::time::timeout(Duration::from_secs(60), operation(stop.clone()));
        within.await.expect("a stopped operation returns")
    };
    let (answer, ()) = tokio::join!(work, async {
        tokio::time::sleep(Duration::from_millis(10)).await;
        stop.cancel();
    });
    answer
}

#[tokio::test(start_paused = true)]
async fn a_start_stopped_as_the_head_hangs_returns() {
    let (stores, node) = node();
    stores.break_call("head", Fault::Hangs);
    let start = duty("run-1");
    let started = stopped(async |stop| node.start_duty(&start, &stop).await).await;
    assert!(matches!(started, Err(NodeError::Aborted)));
}

#[tokio::test(start_paused = true)]
async fn an_operation_stopped_as_its_release_hangs_returns() {
    let (stores, node) = node();
    ended_and_read(&stores, &node).await;
    stores.break_call("release", Fault::Hangs);
    let start = duty("run-2");
    let started = stopped(async |stop| node.start_duty(&start, &stop).await).await;
    assert_eq!(started.unwrap(), StartResult::Started);
}

#[tokio::test(start_paused = true)]
async fn a_delete_stopped_as_its_retire_hangs_returns() {
    let (stores, node) = node();
    ended_and_read(&stores, &node).await;
    stores.break_call("release", Fault::Hangs);
    let run_id = id("run-1");
    let removed = stopped(async |stop| node.remove(&run_id, &Removal::Run, &stop).await).await;
    assert!(matches!(removed, Err(NodeError::Aborted)));
}

#[tokio::test(start_paused = true)]
async fn a_push_stopped_as_its_copies_are_taken_back_returns() {
    let (stores, node) = node();
    ended_with_bytes(&stores, &node).await;
    NodeInbox::close(&stores.inbox, &id("parent"))
        .await
        .unwrap();
    stores.break_call("blobs.delete", Fault::Hangs);
    let child = id("child");
    let served = stopped(async |stop| node.serve_duties(&child, None, &stop).await).await;
    assert!(matches!(served, Err(NodeError::Aborted)));
}

/// An ended run whose values are in blobs, its state read by the node.
async fn ended_and_read(stores: &Stores, node: &Node) {
    let _ = node.start_duty(&duty("run-1"), &never()).await.unwrap();
    let end = json!({ "kind": "run.cancelled", "data": {} });
    stores.lead("run-1", &[end]).await;
    node.state(&id("run-1"), &never()).await.unwrap();
}

#[tokio::test]
async fn a_state_kept_is_forgotten_by_an_erasure_that_failed_part_way() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    ended_and_read(&stores, &node).await;
    stores.break_call("append run-1", Fault::Fails);
    let whole = Removal::Values { principal: None };
    let removed = node.remove(&id("run-1"), &whole, &never()).await;
    assert!(matches!(removed, Err(NodeError::Port(_))));
    assert_eq!(stores.blobs.count(&id("run-1")), 0);
    let state = node.state(&id("run-1"), &never()).await.unwrap();
    assert_eq!(state.status.trigger.as_ref().unwrap().payload, json!(""));
}

#[tokio::test]
async fn a_read_under_way_when_its_run_is_erased_is_not_kept() {
    let (stores, node) = node();
    let node = node.spill_over(0);
    ended_and_read(&stores, &node).await;
    node.states.forget(&id("run-1"));
    stores.break_call("read", Fault::Late);
    let run_id = id("run-1");
    let stop = never();
    let (state, ()) = tokio::join!(node.state(&run_id, &stop), async {
        tokio::time::sleep(Duration::from_millis(10)).await;
        stores.mend();
        // A removal that deletes nothing, so the read has values to keep.
        let swept = node.remove(&run_id, &Removal::Unnamed, &stop).await;
        swept.unwrap();
    });
    let state = state.unwrap();
    assert_eq!(state.status.trigger.as_ref().unwrap().payload, json!("go"));
    assert!(node.states.get(&run_id).is_none());
}

#[tokio::test]
async fn a_removal_refused_puts_no_ended_run_on_offer() {
    let (stores, node) = node();
    ended_and_read(&stores, &node).await;
    let swept = node.remove(&id("run-1"), &Removal::Unnamed, &never()).await;
    swept.unwrap();
    assert!(!stores.offered("run-1").await);
    let whole = Removal::Values { principal: None };
    let removed = node.remove(&id("run-1"), &whole, &never()).await;
    assert_eq!(refused(&removed.unwrap_err()), "values-inline");
    assert!(!stores.offered("run-1").await);
}

#[tokio::test(start_paused = true)]
async fn a_child_whose_start_hangs_holds_back_no_push() {
    let (stores, node) = node();
    let _ = node.start_duty(&duty("parent"), &never()).await.unwrap();
    let timer = json!({
        "kind": "timer.set", "data": { "timerId": "t1", "at": "2026-01-01T00:00:00.000Z" },
    });
    stores.lead("parent", &[spawned("bad", None), timer]).await;
    stores.break_call("append bad", Fault::Hangs);
    let parent = id("parent");
    let served = stopped(async |stop| node.serve_duties(&parent, None, &stop).await).await;
    assert!(matches!(served, Err(NodeError::Aborted)));
    assert_eq!(stores.queued("parent").await, ["input.timer"]);
}

#[tokio::test]
async fn many_bytes_erased_by_name_are_found_in_one_pass() {
    use crate::node::erase::{plan_values, Facts};
    use crate::node::LeaseAnswer;

    let blob = |n: usize| format!("sha256-{n:064x}");
    let count = 3_000;
    let events = (0..count).map(|n| {
        let bytes = json!({ "blob": blob(n), "mediaType": "a/b", "size": 1 });
        let event = json!({
            "v": 1, "runId": "run-1", "id": format!("e{n}"), "seq": n + 1,
            "at": "2026-01-01T00:00:00.000Z", "actor": { "executorId": "a", "lease": 1 },
            "kind": "input.signal", "data": {
                "inputId": format!("i{n}"), "signalName": "s", "signalId": format!("i{n}"),
                "payload": bytes,
            },
        });
        crate::event::parse_event(listing_bytes(event)).unwrap()
    });
    let events: Vec<Event> = events.collect();
    let values = (0..count).map(|n| {
        let blob = crate::event::text::BlobName::new(blob(n)).unwrap();
        ValueRef::Bytes(BytesRef { blob })
    });
    let values: Vec<ValueRef> = values.collect();
    let run_id = id("run-1");
    let facts = Facts {
        run_id: &run_id,
        lease: LeaseAnswer::Held(1),
        events: &events,
        head: None,
    };
    let began = std::time::Instant::now();
    let _ = plan_values(&facts, &values, 0);
    let took = began.elapsed();
    assert!(took < Duration::from_secs(8), "{took:?}");
}
