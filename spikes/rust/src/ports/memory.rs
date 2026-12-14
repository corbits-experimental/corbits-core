//! In-memory log store, lease and inbox, for tests and a node in one process.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use async_trait::async_trait;
use tokio::sync::Notify;

use super::{
    AckRequest, AcquireRequest, AcquireResult, AppendError, AppendRequest, AppendResult, False,
    Inbox, Lease, LeaseLost, LogStore, PortCall, PortError, PullRequest, ReadRequest,
    ReleaseRequest, RenewRequest, RenewResult, True,
};
use crate::event::{Event, Id, Name, NewInput};
use crate::time::iso;

/// A count or seq of the ports as an index; one past `usize` is past any log.
fn index(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}

#[derive(Default)]
struct RunLog {
    events: Vec<Event>,
    lease: Option<u64>,
}

#[derive(Default)]
pub struct MemoryLogStore {
    runs: Mutex<HashMap<Id, RunLog>>,
}

impl MemoryLogStore {
    /// The precedence of §2.2: a retry in place, then `LeaseLost`, then the
    /// fencing append, then `SequenceConflict`, then `DuplicateEvent`.
    fn verdict(log: &RunLog, req: &AppendRequest) -> Option<AppendResult> {
        let head = log.events.len() as u64;
        let placed = |(i, event): (usize, &crate::event::NewEvent)| {
            let seq = index(req.expected_seq.unwrap_or(head)) + i;
            log.events
                .get(seq)
                .is_some_and(|stored| stored.id == event.id)
        };
        if !req.events.is_empty() && req.events.iter().enumerate().all(placed) {
            return Some(AppendResult::Ok { head, owed: false });
        }
        if log.lease.is_some_and(|current| req.lease < current) {
            return Some(AppendResult::Err(AppendError::LeaseLost));
        }
        if req.events.is_empty() {
            return None;
        }
        if req.expected_seq != Some(head) {
            return Some(AppendResult::Err(AppendError::SequenceConflict));
        }
        let duplicate = req
            .events
            .iter()
            .any(|new| log.events.iter().any(|stored| stored.id == new.id));
        duplicate.then_some(AppendResult::Err(AppendError::DuplicateEvent))
    }
}

#[async_trait]
impl LogStore for MemoryLogStore {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        if req.events.iter().any(|event| event.run_id != req.run_id) {
            return Err(PortError(format!(
                "an event names another run than {}",
                req.run_id
            )));
        }
        let mut runs = self.runs.lock().expect("the store is never poisoned");
        let log = runs.entry(req.run_id.clone()).or_default();
        if let Some(verdict) = Self::verdict(log, &req) {
            return Ok(verdict);
        }
        for event in req.events {
            let seq = log.events.len() as u64 + 1;
            log.events.push(Event { seq, event });
        }
        log.lease = Some(req.lease);
        Ok(AppendResult::Ok {
            head: log.events.len() as u64,
            owed: false,
        })
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        let runs = self.runs.lock().expect("the store is never poisoned");
        let from = index(req.from_seq.unwrap_or(1).max(1)) - 1;
        let limit = req.limit.map_or(usize::MAX, index);
        let events = runs
            .get(&req.run_id)
            .map(|log| log.events.iter().skip(from).take(limit).cloned().collect());
        Ok(events.unwrap_or_default())
    }
}

struct Holder {
    executor_id: Name,
    lease: u64,
    expires: Instant,
}

#[derive(Default)]
struct RunLease {
    count: u64,
    holder: Option<Holder>,
}

#[derive(Default)]
pub struct MemoryLease {
    runs: Mutex<HashMap<Id, RunLease>>,
}

fn expires_at(ttl_ms: u64) -> (Instant, crate::event::IsoTime) {
    let ttl = Duration::from_millis(ttl_ms);
    (Instant::now() + ttl, iso(SystemTime::now() + ttl))
}

#[async_trait]
impl Lease for MemoryLease {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        let mut runs = self.runs.lock().expect("the lease is never poisoned");
        let lease = runs.entry(req.run_id).or_default();
        if let Some(holder) = lease.holder.as_ref().filter(|h| h.expires > Instant::now()) {
            return Ok(AcquireResult::Held {
                ok: False,
                held_by: holder.executor_id.clone(),
            });
        }
        lease.count += 1;
        let (expires, expires_at) = expires_at(req.ttl_ms);
        lease.holder = Some(Holder {
            executor_id: req.executor_id,
            lease: lease.count,
            expires,
        });
        Ok(AcquireResult::Acquired {
            ok: True,
            lease: lease.count,
            expires_at,
        })
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        let mut runs = self.runs.lock().expect("the lease is never poisoned");
        let holder = runs
            .get_mut(&req.run_id)
            .and_then(|lease| lease.holder.as_mut())
            .filter(|h| h.lease == req.lease && h.expires > Instant::now());
        Ok(match holder {
            Some(holder) => {
                let (expires, expires_at) = expires_at(req.ttl_ms);
                holder.expires = expires;
                RenewResult::Renewed {
                    ok: True,
                    expires_at,
                }
            }
            None => RenewResult::Lost {
                ok: False,
                error: LeaseLost::LeaseLost,
            },
        })
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<()> {
        let mut runs = self.runs.lock().expect("the lease is never poisoned");
        if let Some(lease) = runs.get_mut(&req.run_id) {
            if lease.holder.as_ref().is_some_and(|h| h.lease == req.lease) {
                lease.holder = None;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct MemoryInbox {
    queues: Mutex<HashMap<Id, Vec<NewInput>>>,
    pushed: Notify,
}

impl MemoryInbox {
    /// The node's side: queues `input` for `run_id`, once per input id.
    ///
    /// # Panics
    ///
    /// Never: the lock is never poisoned, since nothing panics holding it.
    pub fn push(&self, run_id: &Id, input: NewInput) {
        let mut queues = self.queues.lock().expect("the inbox is never poisoned");
        let queue = queues.entry(run_id.clone()).or_default();
        if !queue
            .iter()
            .any(|queued| queued.input_id() == input.input_id())
        {
            queue.push(input);
        }
        self.pushed.notify_waiters();
    }

    fn take(&self, req: &PullRequest) -> Vec<NewInput> {
        let queues = self.queues.lock().expect("the inbox is never poisoned");
        let queue = queues
            .get(&req.run_id)
            .map(Vec::as_slice)
            .unwrap_or_default();
        queue.iter().take(index(req.max)).cloned().collect()
    }
}

#[async_trait]
impl Inbox for MemoryInbox {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        let pushed = self.pushed.notified();
        let inputs = self.take(&req);
        match req.wait_ms {
            Some(wait_ms) if inputs.is_empty() => {
                let _ = tokio::time::timeout(Duration::from_millis(wait_ms), pushed).await;
                Ok(self.take(&req))
            }
            _ => Ok(inputs),
        }
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        let mut queues = self.queues.lock().expect("the inbox is never poisoned");
        if let Some(queue) = queues.get_mut(&req.run_id) {
            queue.retain(|input| !req.input_ids.contains(input.input_id()));
        }
        Ok(())
    }
}
