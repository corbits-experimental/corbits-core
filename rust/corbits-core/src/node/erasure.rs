//! Reading a run's blobs as its log says they are (§3.7).

use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;
use std::sync::Arc;

use async_trait::async_trait;

use super::kept::Kept;
use crate::blobs::store::{BlobBody, BlobPart, BlobStore, Deleting, PutError, PutResult};
use crate::event::decision::ValueRef;
use crate::event::{Decision, Event, Id, Payload};
use crate::ports::{LogStore, PortCall, ReadRequest};

/// What a run's records cover of its blobs, folded as its log grows.
#[derive(Clone, Default)]
struct Covered {
    head: u64,
    /// Where each spilled value was, and its blob, by the seq of its event.
    values: HashMap<u64, Vec<(String, String)>>,
    gone: HashSet<String>,
    /// Erased whole, the run keeps no blob, those no event names included.
    whole: bool,
}

/// Whether a record naming `named` covers the value at `path`: that value,
/// or one that holds it.
fn holds(named: &str, path: &str) -> bool {
    let rest = path.strip_prefix(named);
    rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

impl Covered {
    fn take(&mut self, event: &Event) {
        self.head = event.seq;
        let spilled = event.blobs.iter().flatten();
        let spilled = spilled.filter(|entry| entry.media_type.is_none());
        let spilled: Vec<(String, String)> = spilled
            .map(|entry| (entry.path.clone(), entry.blob.to_string()))
            .collect();
        if !spilled.is_empty() {
            self.values.insert(event.seq, spilled);
        }
        let Payload::Decision(Decision::ValuesErased(erased)) = &event.payload else {
            return;
        };
        let Some(named) = &erased.values else {
            self.whole = true;
            return;
        };
        for value in named {
            match value {
                ValueRef::Bytes(bytes) => {
                    self.gone.insert(bytes.blob.to_string());
                }
                ValueRef::Position(at) => {
                    let values = self.values.get(&at.seq.get()).into_iter().flatten();
                    let covered = values.filter(|(path, _)| holds(&at.path, path));
                    self.gone.extend(covered.map(|(_, blob)| blob.clone()));
                }
            }
        }
    }

    fn has(&self, blob: &str) -> bool {
        self.whole || self.gone.contains(blob)
    }
}

/// A blob store whose reads answer absent for every blob the run's log
/// records as erased, whatever the store still holds: an erasure records
/// first and deletes after, and a delete that failed is made again later.
///
/// A [`Node`](super::Node) reads its blobs through one. Put one in front of
/// any other way out of the store too, such as a server's route for a run's
/// bytes or the store an executor's calls are answered from. Each read asks
/// the log what it gained since the last.
pub struct WithErasure<L> {
    blobs: Arc<dyn BlobStore>,
    log: L,
    covered: Kept<Covered>,
}

impl<L: LogStore> WithErasure<L> {
    /// `blobs` as `log`, the log of the same runs, says they are.
    pub fn new(blobs: Arc<dyn BlobStore>, log: L) -> Self {
        Self {
            blobs,
            log,
            covered: Kept::default(),
        }
    }

    /// The store itself, for a caller that has the run's log in hand and
    /// leaves out what it says is erased.
    pub(super) fn stored(&self) -> &dyn BlobStore {
        &*self.blobs
    }

    async fn covered(&self, run_id: &Id) -> PortCall<Arc<Covered>> {
        let begun = self.covered.begin();
        let known = self.covered.get(run_id).unwrap_or_default();
        let gained = NonZeroU64::MIN.saturating_add(known.head);
        let read = ReadRequest::new(run_id.clone()).from_seq(gained);
        let events = self.log.read(read).await?;
        if events.is_empty() {
            return Ok(known);
        }
        let mut covered = Arc::unwrap_or_clone(known);
        for event in &events {
            covered.take(event);
        }
        let covered = Arc::new(covered);
        self.covered.put(run_id, covered.clone(), begun);
        Ok(covered)
    }
}

#[async_trait]
impl<L: LogStore> BlobStore for WithErasure<L> {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        self.blobs.put(run_id, size, bytes).await
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        if self.covered(run_id).await?.has(blob) {
            return Ok(None);
        }
        self.blobs.get(run_id, blob, part).await
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        let covered = self.covered(run_id).await?;
        let sizes = self.blobs.stat(run_id, blobs).await?;
        let sizes = sizes.into_iter().zip(blobs);
        Ok(sizes
            .map(|(size, blob)| size.filter(|_| !covered.has(blob)))
            .collect())
    }

    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()> {
        self.blobs.delete(run_id, what).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.covered.forget(run_id);
        self.blobs.close(run_id).await
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::blobs::spilling::SpillingLog;
    use crate::blobs::store::MemoryBlobs;
    use crate::ports::memory::MemoryLogStore;
    use crate::ports::{AppendRequest, AppendResult};

    struct Kept {
        run_id: Id,
        log: SpillingLog<Arc<MemoryLogStore>>,
        guard: WithErasure<Arc<MemoryLogStore>>,
        head: u64,
    }

    impl Kept {
        fn new() -> Self {
            let store = Arc::new(MemoryLogStore::default());
            let blobs = Arc::new(MemoryBlobs::default());
            Self {
                run_id: Id::new("run-1").unwrap(),
                log: SpillingLog::new(store.clone(), Some(blobs.clone())).spill_over(0),
                guard: WithErasure::new(blobs, store),
                head: 0,
            }
        }

        async fn append(&mut self, kind: &str, data: Value) {
            let event = json!({
                "v": 1, "runId": self.run_id, "id": format!("e{}", self.head),
                "at": "2026-01-01T00:00:00.000Z",
                "actor": { "executorId": "a", "lease": 1 }, "kind": kind, "data": data,
            });
            let req = AppendRequest {
                run_id: self.run_id.clone(),
                expected_seq: Some(self.head),
                lease: 1,
                events: vec![serde_json::from_value(event).unwrap()],
            };
            let appended = self.log.append(req).await.unwrap();
            assert!(matches!(appended, AppendResult::Ok { .. }));
            self.head += 1;
        }

        async fn signal(&mut self, payload: &str) {
            let data = json!({ "inputId": payload, "signalName": "s", "signalId": payload, "payload": payload });
            self.append("input.signal", data).await;
        }

        /// The names of the values spilled so far, in order.
        async fn names(&self) -> Vec<String> {
            let read = ReadRequest::new(self.run_id.clone());
            let events = self.log.read(read).await.unwrap();
            let named = events.iter().flat_map(|event| event.blobs.iter().flatten());
            named.map(|entry| entry.blob.to_string()).collect()
        }

        /// Which of `names` are held, by a stat and by a get of each.
        async fn held(&self, names: &[String]) -> Vec<bool> {
            let sizes = self.guard.stat(&self.run_id, names).await.unwrap();
            let held: Vec<bool> = sizes.iter().map(Option::is_some).collect();
            for (name, held) in names.iter().zip(&held) {
                let got = self.guard.get(&self.run_id, name, BlobPart::Content).await;
                assert_eq!(got.unwrap().is_some(), *held);
            }
            held
        }
    }

    #[tokio::test]
    async fn a_value_is_absent_once_its_erasure_is_recorded() {
        let mut kept = Kept::new();
        let trigger = json!({ "type": "t", "payload": "one" });
        let started = json!({ "directorRef": "d", "trigger": trigger });
        kept.append("run.started", started).await;
        kept.signal("two").await;
        kept.signal("three").await;
        let names = kept.names().await;
        assert_eq!(kept.held(&names).await, [true, true, true]);

        let position = json!({ "seq": 2, "path": "/payload" });
        kept.append("values.erased", json!({ "values": [position] }))
            .await;
        assert_eq!(kept.held(&names).await, [true, false, true]);

        let bytes = json!({ "blob": names[2] });
        kept.append("values.erased", json!({ "values": [bytes] }))
            .await;
        assert_eq!(kept.held(&names).await, [true, false, false]);

        kept.append("values.erased", json!({})).await;
        assert_eq!(kept.held(&names).await, [false, false, false]);
    }
}
