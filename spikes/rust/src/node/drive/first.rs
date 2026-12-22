//! A run's first append: a start's `run.started`, or a fork's prefix.

use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{asked, run_id_of, Done, Node, NodeError};
use crate::blobs::bytes::{copy_blobs, hand_off, renamed};
use crate::blobs::entries;
use crate::blobs::spill::{spill_one, SpillRefusal};
use crate::blobs::store::{BlobBody, BlobStore, ByteRange, Deleting, PutError, PutResult};
use crate::event::{Failure, Id};
use crate::json::to_json;
use crate::node::duties::StartDuty;
use crate::node::erase::no_such_run;
use crate::node::fork::{check_values, prefix_of, value_blobs};
use crate::node::start::{first_verdict, FirstFacts, StartResult, Unfinished};
use crate::node::LeaseAnswer;
use crate::ports::{AppendError, AppendResult, PortCall};

/// The blobs a caller puts, remembered so what it put for an append that
/// was refused is deleted again.
struct TakingBack<'a> {
    blobs: &'a dyn BlobStore,
    put: Mutex<Vec<String>>,
}

impl TakingBack<'_> {
    fn unput(self, run_id: &str) -> PortCall<()> {
        let put = self.put.into_inner().expect("never poisoned");
        if put.is_empty() {
            return Ok(());
        }
        self.blobs.delete(run_id, &Deleting::Only(put))
    }
}

impl BlobStore for TakingBack<'_> {
    fn put(&self, run_id: &str, size: Option<u64>, bytes: &[u8]) -> Result<PutResult, PutError> {
        let put = self.blobs.put(run_id, size, bytes)?;
        let mut all = self.put.lock().expect("never poisoned");
        all.push(put.blob.clone());
        Ok(put)
    }

    fn get(
        &self,
        run_id: &str,
        blob: &str,
        range: Option<ByteRange>,
        stored: bool,
    ) -> Option<BlobBody> {
        self.blobs.get(run_id, blob, range, stored)
    }

    fn stat(&self, run_id: &str, blob: &str) -> Option<u64> {
        self.blobs.stat(run_id, blob)
    }

    fn delete(&self, run_id: &str, what: &Deleting) -> PortCall<()> {
        self.blobs.delete(run_id, what)
    }

    fn close(&self, run_id: &str) -> PortCall<()> {
        self.blobs.close(run_id)
    }
}

/// The events a first append makes under a lease, given whether the run
/// had no log, or why it makes none.
type Events<'a> = dyn FnMut(u64, bool) -> Done<Result<Vec<Value>, StartResult>> + Send + 'a;

impl Node {
    /// `startRun`: `run.started` alone at seq 1. What it spilled for a run
    /// it then did not start is deleted.
    pub async fn start(&self, duty: &StartDuty, stop: &CancellationToken) -> Done<StartResult> {
        let id = (self.ids)();
        let run_id = &duty.run_id;
        let taking = self.blobs.as_deref().map(|blobs| TakingBack {
            blobs,
            put: Mutex::default(),
        });
        let blobs = taking.as_ref().map(|taking| taking as &dyn BlobStore);
        let mut events = |lease, _| {
            let given = json!({ "kind": "run.started", "data": to_json(&duty.started) });
            let draft = hand_off(blobs, run_id, given)?;
            Ok(match spill_one(blobs, run_id, &draft, self.spill_over, 0) {
                Ok(draft) => Ok(vec![self.stamped(run_id, lease, &draft, &id, None)]),
                Err(SpillRefusal::TooLarge(_)) => Err(StartResult::TooLarge),
                Err(SpillRefusal::BlobNotHeld(_)) => Err(StartResult::BlobNotHeld),
                Err(SpillRefusal::Closed(closed)) => return Err(closed.into()),
            })
        };
        let result = self.append_first(run_id, true, &mut events, stop).await?;
        if let Some(taking) = taking.filter(|_| result != StartResult::Started) {
            taking.unput(run_id)?;
        }
        Ok(result)
    }

    /// `forkRun`: a run of its own that begins with another's first
    /// `through` events, and answers its id.
    pub async fn fork(
        &self,
        from: &str,
        through: u64,
        run_id: Option<&str>,
        stop: &CancellationToken,
    ) -> Done<Result<Id, Failure>> {
        let from = match run_id_of(from) {
            Ok(from) => from,
            Err(refused) => return Ok(Err(refused)),
        };
        let log: Vec<Value> = self.log(&from, stop).await?.iter().map(to_json).collect();
        if log.is_empty() {
            return Ok(Err(no_such_run(&from)));
        }
        let (prefix, run_id) = match self.cut(&log, &from, through, run_id) {
            Ok(cut) => cut,
            Err(refused) => return Ok(Err(refused)),
        };
        let mut events = |_, fresh: bool| {
            let blobs = self.blobs.as_deref().filter(|_| fresh);
            let listed = prefix.iter().flat_map(entries);
            let names = match blobs {
                Some(blobs) => {
                    let ids = listed.map(|entry| entry.blob.to_string());
                    copy_blobs(blobs, &from, &run_id, ids)?
                }
                None => HashMap::new(),
            };
            let rehomed = |event: &Value| rehome(event, &run_id, &names);
            Ok(Ok(prefix.iter().map(rehomed).collect()))
        };
        let started = self.append_first(&run_id, false, &mut events, stop).await?;
        Ok(new_run(started, run_id))
    }

    /// The prefix a fork takes and the id of the run it makes, or why not.
    fn cut<'a>(
        &self,
        log: &'a [Value],
        from: &Id,
        through: u64,
        run_id: Option<&str>,
    ) -> Result<(&'a [Value], Id), Failure> {
        let prefix = prefix_of(log, through)?;
        let run_id = run_id.map_or_else(|| Ok((self.ids)()), run_id_of)?;
        if run_id == *from {
            let message = format!("a fork of run {from} needs an id of its own");
            return Err(Failure::new("invalid-request", message));
        }
        let size = |blob: &String| self.blobs.as_deref()?.stat(from, blob);
        let sizes: Vec<Option<u64>> = value_blobs(prefix).iter().map(size).collect();
        check_values(log, prefix, &sizes)?;
        Ok((prefix, run_id))
    }

    async fn append_first(
        &self,
        run_id: &Id,
        refuse_logged: bool,
        events: &mut Events<'_>,
        stop: &CancellationToken,
    ) -> Done<StartResult> {
        let lease = self.acquire(run_id, self.lease_ttl_ms, stop).await?;
        let LeaseAnswer::Held(held) = lease else {
            let facts = FirstFacts {
                lease,
                fresh: false,
                first: None,
            };
            return Ok(first_verdict(facts, refuse_logged).answer);
        };
        let mut unfinished = false;
        let result = async {
            let fresh = asked(stop, self.log_store.head(run_id)).await? == 0;
            let first = if refuse_logged && !fresh {
                None
            } else {
                Some(events(held, fresh)?)
            };
            self.append_judged(
                run_id,
                held,
                (fresh, first),
                refuse_logged,
                &mut unfinished,
                stop,
            )
            .await
        };
        let result = result.await;
        self.release(run_id, held, unfinished).await;
        result
    }

    async fn append_judged(
        &self,
        run_id: &Id,
        held: u64,
        (fresh, first): (bool, Option<Result<Vec<Value>, StartResult>>),
        refuse_logged: bool,
        unfinished: &mut bool,
        stop: &CancellationToken,
    ) -> Done<StartResult> {
        let first = first.map(|first| {
            first.map(|events| {
                let read = events.into_iter().map(serde_json::from_value);
                read.collect::<Result<Vec<_>, _>>()
            })
        });
        let first = match first {
            Some(Ok(events)) => Some(Ok(
                events.map_err(|error| NodeError::Invalid(error.to_string()))?
            )),
            Some(Err(why)) => Some(Err(why)),
            None => None,
        };
        let facts = FirstFacts {
            lease: LeaseAnswer::Held(held),
            fresh,
            first,
        };
        let verdict = first_verdict(facts, refuse_logged);
        *unfinished = verdict.release == Some(Unfinished::Yes);
        let Some(events) = verdict.append else {
            return Ok(verdict.answer);
        };
        let events = events.iter().map(to_json).collect();
        let appended = self.append(run_id, Some(0), held, events, stop).await?;
        let (answer, logged) = match appended {
            AppendResult::Ok { .. } => (verdict.answer, true),
            AppendResult::Err(AppendError::SequenceConflict) => (StartResult::Exists, true),
            AppendResult::Err(_) => (StartResult::Busy, false),
        };
        *unfinished = logged && verdict.release == Some(Unfinished::IfLogged);
        Ok(answer)
    }
}

/// An event of the source as the fork's, its blobs under their names there.
fn rehome(event: &Value, run_id: &Id, names: &HashMap<String, String>) -> Value {
    let mut event = event.clone();
    if let Some(fields) = event.as_object_mut() {
        for key in ["seq", "prev", "proof"] {
            fields.remove(key);
        }
    }
    event["runId"] = json!(run_id);
    renamed(event, names)
}

/// What a fork answers for how its first append came out.
fn new_run(started: StartResult, run_id: Id) -> Result<Id, Failure> {
    let (code, message) = match started {
        StartResult::Started => return Ok(run_id),
        StartResult::Exists => ("run-exists", format!("run {run_id} already exists")),
        StartResult::Busy => (
            "run-busy",
            format!("run {run_id} is held by another executor"),
        ),
        StartResult::Deleted => (
            "run-deleted",
            format!("run {run_id} was deleted: a run id is used once"),
        ),
        StartResult::TooLarge => (
            "too-large",
            format!("run {run_id}'s first events are over the size an event may be"),
        ),
        StartResult::BlobNotHeld => (
            "blob-not-held",
            format!("run {run_id}'s start names bytes the run does not hold"),
        ),
    };
    Err(Failure::new(code, message))
}
