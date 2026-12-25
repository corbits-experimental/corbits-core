//! The ports a scenario's executors are given: memory stores that note what
//! is asked of them, the scripted driven ports, and the scripted director.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::future::Future;
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::matches::matches;
use super::world::{CallRecord, CallScript, World};
use crate::fixtures::module;
use crate::json::to_json;
use corbits_core::blobs::store::{
    BlobBody, BlobPart, BlobStore, Deleting, MemoryBlobs, PutError, PutResult,
};
use corbits_core::director::{Cause, Command, Director, DirectorError, Resolver};
use corbits_core::event::{Event, Failure, Id, IsoTime, Name, NewInput, Op, PortResult};
use corbits_core::hex;
use corbits_core::modules::Module;
use corbits_core::ports::driven::{Bytes, DrivenPort, ModuleAdapter, PortContext};
use corbits_core::ports::memory::{MemoryInbox, MemoryLogStore};
use corbits_core::ports::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Inbox, Lease, LogStore,
    PortCall, PortError, PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest,
    RenewResult,
};
use corbits_core::state::RunState;
use corbits_core::time::{instant_ms, iso_ms};

/// How an operation a step names behaves from then on.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Fault {
    Answers,
    Rejects,
    Hangs,
    /// An append's answer says the node still owes its duties.
    Owed,
    Result(Value),
}

#[derive(Default)]
struct Holding {
    last: u64,
    holder: Option<(Name, u64)>,
    holders: HashMap<u64, String>,
}

/// The run's stores, behind the faults the steps set.
pub(super) struct Stores {
    pub world: Arc<World>,
    pub log: MemoryLogStore,
    pub inbox: MemoryInbox,
    faults: Mutex<HashMap<String, Fault>>,
    holding: Mutex<Holding>,
    clock: IsoTime,
    /// The format a starting event is read back under, when not this one's.
    formats: HashMap<u64, u64>,
}

impl Stores {
    pub fn new(world: Arc<World>, last: u64, clock: IsoTime, formats: HashMap<u64, u64>) -> Self {
        Self {
            world,
            log: MemoryLogStore::default(),
            inbox: MemoryInbox::default(),
            faults: Mutex::default(),
            holding: Mutex::new(Holding {
                last,
                ..Holding::default()
            }),
            clock,
            formats,
        }
    }

    pub fn set(&self, faults: &HashMap<String, Fault>) {
        let mut modes = self.faults.lock().expect("never poisoned");
        modes.extend(faults.iter().map(|(op, mode)| (op.clone(), mode.clone())));
    }

    /// The step `{ expire }`: the holder is let go, as by a lease that ran
    /// out.
    pub fn expire(&self) {
        self.holding.lock().expect("never poisoned").holder = None;
    }

    fn mode(&self, op: &str) -> Fault {
        let modes = self.faults.lock().expect("never poisoned");
        modes.get(op).cloned().unwrap_or(Fault::Answers)
    }

    async fn faulted<T: DeserializeOwned>(
        &self,
        op: &str,
        call: impl Future<Output = PortCall<T>> + Send,
    ) -> PortCall<T> {
        match self.mode(op) {
            Fault::Answers | Fault::Owed => call.await,
            Fault::Rejects => Err(PortError::new("unreachable")),
            Fault::Hangs => std::future::pending().await,
            Fault::Result(result) => {
                serde_json::from_value(result).map_err(|error| PortError::new(error.to_string()))
            }
        }
    }

    /// An append as the ledger sees it, past the faults.
    pub async fn appended(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let _busy = self.world.busy();
        self.world.book().appending(&req);
        let result = self.log.append(req.clone()).await?;
        if let AppendResult::Ok { head, .. } = result {
            self.world.book().appended(req, head);
        }
        Ok(result)
    }

    fn expires(&self, ttl_ms: NonZeroU64) -> IsoTime {
        iso_ms(
            instant_ms(&self.clock)
                .unwrap_or(0)
                .saturating_add_unsigned(ttl_ms.get()),
        )
    }
}

#[async_trait]
impl LogStore for Stores {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let owes = matches!(self.mode("logStore.append"), Fault::Owed);
        let appended = self.faulted("logStore.append", self.appended(req)).await?;
        Ok(match appended {
            AppendResult::Ok { head, owed } => AppendResult::Ok {
                head,
                owed: owed || owes,
            },
            refused @ AppendResult::Err(_) => refused,
        })
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        let read = async {
            let _busy = self.world.busy();
            let mut events = self.log.read(req).await?;
            for event in &mut events {
                if let Some(v) = self.formats.get(&event.seq) {
                    event.event.set_format(*v);
                }
            }
            Ok(events)
        };
        self.faulted("logStore.read", read).await
    }
}

#[async_trait]
impl Inbox for Stores {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        let pull = async {
            // A pull that waits waits on the world, which is at rest then.
            let waits = req.wait_ms.is_some_and(|ms| ms > 0);
            let _busy = (!waits).then(|| self.world.busy());
            self.inbox.pull(req).await
        };
        self.faulted("inbox.pull", pull).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        let ack = async {
            let _busy = self.world.busy();
            for input_id in &req.input_ids {
                self.world.book().acking(input_id);
            }
            self.inbox.ack(req.clone()).await?;
            let acked = req
                .input_ids
                .iter()
                .map(|input_id| format!("ack {input_id}"));
            self.world.book().order.extend(acked);
            Ok(())
        };
        self.faulted("inbox.ack", ack).await
    }
}

#[async_trait]
impl Lease for Stores {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        let acquire = async {
            self.world.moved();
            let mut holding = self.holding.lock().expect("never poisoned");
            if let Some((held_by, _)) = &holding.holder {
                return Ok(AcquireResult::Held {
                    held_by: held_by.clone(),
                });
            }
            holding.last += 1;
            let lease = holding.last;
            holding.holders.insert(lease, req.executor_id.to_string());
            let mut book = self.world.book();
            book.grant(&req.executor_id, lease);
            book.order.push("acquire".into());
            holding.holder = Some((req.executor_id, lease));
            Ok(AcquireResult::Acquired {
                lease,
                expires_at: self.expires(req.ttl_ms),
            })
        };
        self.faulted("lease.acquire", acquire).await
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        let renew = async {
            self.world.moved();
            let holding = self.holding.lock().expect("never poisoned");
            let holder = holding.holder.as_ref();
            Ok(if holder.is_some_and(|(_, held)| *held == req.lease) {
                RenewResult::Renewed {
                    expires_at: self.expires(req.ttl_ms),
                }
            } else {
                RenewResult::Lost
            })
        };
        self.faulted("lease.renew", renew).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        let release = async {
            self.world.moved();
            let mut holding = self.holding.lock().expect("never poisoned");
            let executor = holding.holders.get(&req.lease).cloned();
            let executor = executor.unwrap_or_else(|| req.lease.to_string());
            let release = json!({ "executor": executor, "unfinished": req.unfinished });
            let mut book = self.world.book();
            book.releases.push(release);
            book.order.push("release".into());
            let holder = holding.holder.as_ref();
            if holder.is_some_and(|(_, held)| *held == req.lease) {
                holding.holder = None;
            }
            Ok(if req.lease == holding.last {
                ReleaseResult::Released
            } else {
                ReleaseResult::Lost
            })
        };
        self.faulted("lease.release", release).await
    }
}

/// The run's blobs: those the scenario starts with, as stored, and what is
/// put.
pub(super) struct WorldBlobs {
    world: Arc<World>,
    given: HashMap<String, Vec<u8>>,
    put: MemoryBlobs,
}

impl WorldBlobs {
    pub fn new(world: Arc<World>, given: &BTreeMap<String, String>) -> Result<Self, String> {
        let stored = |(name, text): (&String, &String)| {
            let bytes = hex::decode(text).ok_or_else(|| format!("blob {name} is not hex"))?;
            Ok((name.clone(), bytes))
        };
        Ok(Self {
            world,
            given: given.iter().map(stored).collect::<Result<_, String>>()?,
            put: MemoryBlobs::default(),
        })
    }
}

#[async_trait]
impl BlobStore for WorldBlobs {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        let put = self.put.put(run_id, size, bytes).await?;
        self.world.book().order.push("put".into());
        Ok(put)
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        match self.given.get(blob) {
            Some(held) => Ok(Some(BlobBody::of(held, part))),
            None => self.put.get(run_id, blob, part).await,
        }
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        let mut sizes = self.put.stat(run_id, blobs).await?;
        for (blob, size) in blobs.iter().zip(&mut sizes) {
            if let Some(held) = self.given.get(blob) {
                *size = Some(BlobBody::of(held, BlobPart::Content).size);
            }
        }
        Ok(sizes)
    }

    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()> {
        self.put.delete(run_id, what).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.put.close(run_id).await
    }
}

/// A scripted value as it is handed over: `{ $repeat: [text, times] }` is a
/// long string and `{ $bytes, mediaType, ... }` a block of bytes.
fn scripted(value: &Value, bytes: Option<&Bytes>) -> Value {
    match value {
        Value::Array(items) => items.iter().map(|item| scripted(item, bytes)).collect(),
        Value::Object(fields) => {
            if let Some(Value::Array(repeat)) = fields.get("$repeat") {
                let text = repeat[0].as_str().unwrap_or_default();
                let times = repeat[1].as_u64().unwrap_or_default();
                return json!(text.repeat(usize::try_from(times).unwrap_or(0)));
            }
            let held = fields.get("$bytes").and_then(Value::as_str);
            if let Some((held, bytes)) = held.and_then(hex::decode).zip(bytes) {
                let media_type = fields["mediaType"].as_str().unwrap_or_default();
                let mut block = fields.clone();
                block.shift_remove("$bytes");
                if let Value::Object(handed) = bytes.hand(held, media_type) {
                    block.extend(handed);
                }
                return block.into();
            }
            let each = |(key, item): (&String, &Value)| (key.clone(), scripted(item, bytes));
            fields.iter().map(each).collect()
        }
        other => other.clone(),
    }
}

/// The driven ports of one executor: every op answers as the scenario
/// scripts its intent.
#[derive(Clone)]
pub(super) struct Scripted {
    pub world: Arc<World>,
    pub executor: String,
}

impl Scripted {
    async fn answer(
        &self,
        port: &str,
        op: &str,
        input: Value,
        context: PortContext,
    ) -> Result<Value, Failure> {
        let (world, executor) = (&self.world, &self.executor);
        let intent_id = context.intent_id.to_string();
        let (deliver, delivered) = oneshot::channel();
        let (index, script) = {
            let mut book = world.book();
            let scripts = book.scripts.get_mut(&intent_id);
            let script = scripts.and_then(VecDeque::pop_front);
            let made = format!("{executor} called {port}.{op} for {intent_id}");
            if script.is_none() {
                book.problems.push(format!("{made}, unscripted"));
            }
            book.calling(executor, &intent_id, &made);
            let answers = script.as_ref().filter(|script| !script.hang);
            book.calls.push(CallRecord {
                executor: executor.clone(),
                port: port.into(),
                op: op.into(),
                intent_id: intent_id.clone(),
                input,
                context: to_json(&context),
                aborted: false,
                done: false,
                auto: answers.is_some_and(|script| !script.held),
                deliver: answers.map(|_| deliver),
            });
            book.order.push(format!("call {intent_id}"));
            (book.calls.len() - 1, script.unwrap_or_default())
        };
        world.moved();
        let mut delivered = std::pin::pin!(delivered);
        let mut answers = !script.hang;
        let heard = tokio::select! {
            biased;
            () = context.signal.cancelled() => true,
            Ok(()) = &mut delivered => false,
        };
        if heard {
            let mut book = world.book();
            book.calls[index].aborted = true;
            book.order.push(format!("abort {intent_id}"));
            answers = false;
        }
        if heard && script.deaf {
            answers = delivered.await.is_ok();
        }
        {
            let mut book = world.book();
            book.calls[index].done = true;
            if !heard {
                book.order.push(format!("answer {intent_id}"));
            }
        }
        world.moved();
        if !answers {
            return Err(Failure::new("aborted", "aborted"));
        }
        script.result(&context.bytes).await
    }
}

impl CallScript {
    async fn result(self, bytes: &Bytes) -> Result<Value, Failure> {
        if let Some(reads) = self.reads {
            bytes.open(&reads.blob, None).await?;
        }
        if let Some(thrown) = self.throws {
            return Err(PortError::new(thrown).into());
        }
        let mut answer = scripted(&self.answer.unwrap_or_default(), Some(bytes));
        // A wait past what the log holds is a port's to answer and the
        // executor's to refuse, so it is not judged on the way.
        let wait = answer.get_mut("error").and_then(Value::as_object_mut);
        let wait = wait.and_then(|error| error.shift_remove("retryAfterMs"));
        let answered = serde_json::from_value(answer);
        let mut answered: PortResult<Value> =
            answered.map_err(|error| PortError::new(error.to_string()))?;
        if let PortResult::Err(failure) = &mut answered {
            failure.retry_after_ms = wait
                .and_then(|ms| ms.as_f64())
                .and_then(|ms| ms.try_into().ok());
        }
        answered.into_result()
    }
}

#[async_trait]
impl DrivenPort for Scripted {
    async fn call(&self, op: Op, input: Value, context: PortContext) -> Result<Value, Failure> {
        let (port, op) = op.name().split_once('.').unwrap_or_default();
        self.answer(port, op, input, context).await
    }
}

/// A module's ops, as scripted as the kernel's.
pub(super) struct ScriptedModule {
    pub ports: Scripted,
    pub name: String,
    pub ops: HashSet<String>,
}

#[async_trait]
impl ModuleAdapter for ScriptedModule {
    fn serves(&self, op: &str) -> bool {
        self.ops.contains(op)
    }

    async fn call(&self, op: &str, input: Value, context: PortContext) -> Result<Value, Failure> {
        let ports = &self.ports;
        ports.answer(&self.name, op, input, context).await
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Decision {
    cause: Value,
    state: Option<Value>,
    commands: Option<Vec<Value>>,
    throws: Option<String>,
}

/// One script of decisions, taken in order whichever executor decides.
pub(super) struct Script {
    pub world: Arc<World>,
    pub reference: String,
    pub decisions: Vec<Decision>,
    taken: Mutex<usize>,
    modules: Vec<Arc<dyn Module>>,
}

impl Script {
    pub fn new(
        world: Arc<World>,
        reference: String,
        decisions: Vec<Decision>,
        modules: &[String],
    ) -> Result<Self, String> {
        let held = modules.iter().map(|name| module(name).map(Arc::from));
        Ok(Self {
            world,
            reference,
            decisions,
            taken: Mutex::default(),
            modules: held.collect::<Result<_, _>>()?,
        })
    }

    /// The decisions no executor asked for.
    pub fn left(&self) -> usize {
        let taken = *self.taken.lock().expect("never poisoned");
        self.decisions.len().saturating_sub(taken)
    }
}

/// The scenario's director under one hash.
struct Version {
    script: Arc<Script>,
    hash: String,
}

impl Director for Version {
    fn director_ref(&self) -> &str {
        &self.script.reference
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.script.modules
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let Script {
            world,
            decisions,
            taken,
            ..
        } = self.script.as_ref();
        let index = {
            let mut taken = taken.lock().expect("never poisoned");
            *taken += 1;
            *taken - 1
        };
        let which = format!("decide {}", index + 1);
        let mut book = world.book();
        let event = match cause {
            Cause::Started { .. } => None,
            Cause::Input { event } => Some(&***event),
            Cause::Outcome { event, .. } => Some(&***event),
        };
        book.deciding(event, &which);
        let seen = to_json(cause);
        let Some(decision) = decisions.get(index) else {
            book.problems
                .push(format!("{which} is not scripted: {seen}"));
            return Ok(Vec::new());
        };
        if !matches(&seen, &decision.cause, true) {
            book.problems.push(format!("{which}: cause {seen}"));
        }
        if let Some(pattern) = &decision.state {
            let state = to_json(state);
            if !matches(&state, pattern, true) {
                book.problems.push(format!("{which}: state {state}"));
            }
        }
        if let Some(thrown) = &decision.throws {
            return Err(thrown.clone().into());
        }
        let commands = decision.commands.iter().flatten();
        Ok(commands.map(|c| Command::Wire(scripted(c, None))).collect())
    }
}

/// How one executor finds the scenario's director.
pub(super) struct Resolving {
    pub script: Arc<Script>,
    pub executor: String,
    pub resolves: bool,
    pub hash: String,
    pub previous: Vec<String>,
}

impl Resolving {
    fn version(&self, hash: &str) -> Arc<dyn Director> {
        Arc::new(Version {
            script: self.script.clone(),
            hash: hash.into(),
        })
    }
}

impl Resolver for Resolving {
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
        let world = &self.script.world;
        world.book().resolving(&self.executor, hash);
        if !self.holds(reference) {
            return None;
        }
        let kept = hash.filter(|hash| self.previous.iter().any(|held| held == hash));
        Some(self.version(kept.unwrap_or(&self.hash)))
    }

    fn holds(&self, reference: &str) -> bool {
        self.resolves && reference == self.script.reference
    }
}

/// The ids `a-1`, `a-2`, … of executor `a`.
pub(super) fn ids(executor: &str) -> corbits_core::executor::Ids {
    let (prefix, minted) = (executor.to_string(), Mutex::new(0_u64));
    Arc::new(move || {
        let mut minted = minted.lock().expect("never poisoned");
        *minted += 1;
        Id::new(format!("{prefix}-{minted}")).expect("an executor's name and a number make an id")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_lease_handed_on_is_lost_to_the_one_who_releases_it() {
        let clock = IsoTime::new("2026-11-24T10:00:00.000Z").unwrap();
        let stores = Stores::new(Arc::default(), 0, clock, HashMap::new());
        let read = |request| serde_json::from_value(request).unwrap();
        for executor in ["a", "b"] {
            let acquire = json!({ "runId": "run-1", "executorId": executor, "ttlMs": 1 });
            let acquired = stores
                .acquire(serde_json::from_value(acquire).unwrap())
                .await;
            assert!(matches!(acquired, Ok(AcquireResult::Acquired { .. })));
            stores.expire();
        }
        let release = |lease: u64| read(json!({ "runId": "run-1", "lease": lease }));
        let old = stores.release(release(1)).await.unwrap();
        assert!(matches!(old, ReleaseResult::Lost));
        let latest = stores.release(release(2)).await.unwrap();
        assert!(matches!(latest, ReleaseResult::Released));
    }
}
