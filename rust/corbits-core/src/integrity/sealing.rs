//! A log whose every event is sealed as it is appended.

use std::num::NonZeroU64;
use std::sync::Arc;

use async_trait::async_trait;

use super::Scheme;
use crate::event::{Event, Id, NewEvent};
use crate::ports::log::check_append;
use crate::ports::{
    AppendError, AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall,
    ReadRequest, RunsPage,
};

/// A log store that seals: each event is linked to the one before it, and
/// signed when the scheme signs, as it is appended.
///
/// A node puts this in front of its store, so whoever appends holds no key
/// and computes no link, and every event the store holds was sealed here
/// for the run it is in. A batch in which an event carries a `prev` or a
/// `proof` of its own is answered [`AppendError::ChainBroken`].
///
/// It goes inside a [`SpillingLog`](crate::blobs::spilling::SpillingLog),
/// since what is sealed is what is stored:
///
/// ```
/// use std::sync::Arc;
///
/// use corbits_core::blobs::spilling::SpillingLog;
/// use corbits_core::blobs::store::MemoryBlobs;
/// use corbits_core::integrity::SealingLog;
/// use corbits_core::integrity_sha256::Sha256Scheme;
/// use corbits_core::ports::memory::MemoryLogStore;
///
/// let store = MemoryLogStore::default();
/// let sealing = SealingLog::new(store, Arc::new(Sha256Scheme::default()));
/// let log = SpillingLog::new(sealing, Some(Arc::new(MemoryBlobs::default())));
/// ```
#[derive(Clone)]
pub struct SealingLog<L> {
    log: L,
    scheme: Arc<dyn Scheme>,
}

/// Whether the event claims a link of its own.
fn is_sealed(event: &NewEvent) -> bool {
    event.prev.is_some() || event.proof.is_some()
}

impl<L> SealingLog<L> {
    /// `log` with every event sealed by `scheme`.
    pub fn new(log: L, scheme: Arc<dyn Scheme>) -> Self {
        Self { log, scheme }
    }
}

impl<L: LogStore> SealingLog<L> {
    /// The answer to an append whose head the log did not have when it was
    /// read. Its events are never handed to the store: another writer may
    /// have put the head there since, and the store would take events sealed
    /// after a head they do not follow. The store still says first whether
    /// the lease is lost, of an append that only fences.
    async fn behind(&self, run_id: Id, lease: u64) -> PortCall<AppendResult> {
        let fence = AppendRequest {
            run_id,
            expected_seq: None,
            lease,
            events: Vec::new(),
        };
        Ok(match self.log.append(fence).await? {
            AppendResult::Ok { .. } => AppendResult::Err(AppendError::SequenceConflict),
            refused @ AppendResult::Err(_) => refused,
        })
    }
}

#[async_trait]
impl<L: LogStore> LogStore for SealingLog<L> {
    async fn append(&self, mut req: AppendRequest) -> PortCall<AppendResult> {
        // The store refuses a malformed append in its own words, and one
        // that only fences has nothing to seal.
        if req.events.is_empty() || check_append(&req).is_err() {
            return self.log.append(req).await;
        }
        if req.events.iter().any(is_sealed) {
            return Ok(AppendResult::Err(AppendError::ChainBroken));
        }
        // An event once written never changes, so its head read apart from
        // the append is the one it follows, a retry's too.
        let head = match req.expected_seq.and_then(NonZeroU64::new) {
            None => None,
            Some(seq) => {
                let read = ReadRequest::new(req.run_id.clone()).from_seq(seq).limit(1);
                match self.log.read(read).await?.into_iter().next() {
                    None => return self.behind(req.run_id, req.lease).await,
                    head => head,
                }
            }
        };
        let head = head.as_deref();
        req.events = self.scheme.seal(head, req.events).await?;
        self.log.append(req).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

#[async_trait]
impl<L: NodeLog> NodeLog for SealingLog<L> {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.log.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.log.delete(run_id).await
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};
    use tokio_util::sync::CancellationToken;

    use super::*;
    use crate::blobs::spilling::SpillingLog;
    use crate::blobs::store::MemoryBlobs;
    use crate::crypto::SigningKey;
    use crate::event::Name;
    use crate::integrity::{verify_log, LogVerdict};
    use crate::integrity_sha256::Sha256Scheme;
    use crate::json::to_json;
    use crate::node::drive::Node;
    use crate::node::duties::StartDuty;
    use crate::node::start::StartResult;
    use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};

    fn run_id() -> Id {
        Id::new("run-1").unwrap()
    }

    fn checkpoints(expected: u64, ids: &[&str]) -> AppendRequest {
        let event = |id: &&str| {
            let event = json!({
                "v": 1, "runId": "run-1", "id": id, "at": "2026-01-01T00:00:00.000Z",
                "actor": { "executorId": "a", "lease": 1 },
                "kind": "checkpoint", "data": { "message": id },
            });
            serde_json::from_value(event).unwrap()
        };
        AppendRequest {
            run_id: run_id(),
            expected_seq: Some(expected),
            lease: 1,
            events: ids.iter().map(event).collect(),
        }
    }

    async fn stored(log: &impl LogStore) -> Vec<Value> {
        log.read(ReadRequest::new(run_id()))
            .await
            .unwrap()
            .iter()
            .map(to_json)
            .collect()
    }

    #[tokio::test]
    async fn a_node_and_what_appends_after_it_write_one_signed_chain() {
        let key = SigningKey::generate().unwrap();
        let scheme = Arc::new(Sha256Scheme::default().signing_with(key));
        let blobs = Arc::new(MemoryBlobs::default());
        let sealing = SealingLog::new(MemoryLogStore::default(), scheme.clone());
        let log = Arc::new(SpillingLog::new(sealing, Some(blobs.clone())));
        let node = Node::new(
            Name::new("node").unwrap(),
            log.clone(),
            Arc::new(MemoryLease::default()),
            Arc::new(MemoryInbox::default()),
            Some(blobs),
        )
        .spill_over(0);
        let started = json!({
            "directorRef": "demo", "trigger": { "type": "manual", "payload": "a payload" },
        });
        let duty = StartDuty {
            run_id: run_id(),
            started: serde_json::from_value(started).unwrap(),
        };
        let started = node.start_duty(&duty, &CancellationToken::new()).await;
        assert_eq!(started.unwrap(), StartResult::Started);
        for (expected, ids) in [(1, ["e2", "e3"]), (3, ["e4", "e5"])] {
            let appended = log.append(checkpoints(expected, &ids)).await.unwrap();
            assert!(matches!(appended, AppendResult::Ok { .. }));
        }

        let events = stored(&log).await;
        assert_eq!(events.len(), 5);
        assert_eq!(events[0]["data"]["trigger"]["payload"], "");
        let trusted = [scheme.key().unwrap().to_string()];
        let verdict = verify_log(&events, &[&*scheme], Some(&trusted));
        assert!(matches!(verdict, LogVerdict::Whole { .. }), "{verdict:?}");
    }

    #[tokio::test]
    async fn an_append_past_the_head_leaves_nothing_behind() {
        let log = SealingLog::new(MemoryLogStore::default(), Arc::new(Sha256Scheme::default()));
        let refused = log.append(checkpoints(4, &["e5"])).await.unwrap();
        assert_eq!(refused, AppendResult::Err(AppendError::SequenceConflict));
        assert!(stored(&log).await.is_empty());
    }
}
