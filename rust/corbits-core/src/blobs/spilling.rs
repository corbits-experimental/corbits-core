//! A log whose large values leave it for the run's blobs as they are
//! appended (§3.7).

use std::num::NonZeroU64;
use std::sync::{Arc, Mutex, PoisonError};

use async_trait::async_trait;

use super::bytes::listing_bytes;
use super::spill::{spill, too_large, SPILL_OVER_BYTES};
use super::store::{BlobBody, BlobPart, BlobStore, Deleting, PutError, PutResult};
use crate::event::decision::ValuesErased;
use crate::event::{parse_new_event, Decision, Event, Id, NewEvent, Payload};
use crate::json::to_json;
use crate::ports::{
    AppendError, AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall,
    PortError, PortErrorKind, ReadRequest, RunsPage,
};

/// A blob store that remembers what was put through it, so what was put
/// for an append that was refused is deleted again.
pub(crate) struct TakingBack<'a> {
    blobs: &'a dyn BlobStore,
    put: Mutex<Vec<String>>,
}

impl<'a> TakingBack<'a> {
    pub fn new(blobs: &'a dyn BlobStore) -> Self {
        Self {
            blobs,
            put: Mutex::default(),
        }
    }

    /// Deletes what was put.
    pub async fn unput(self, run_id: &Id) -> PortCall<()> {
        let put = self
            .put
            .into_inner()
            .unwrap_or_else(PoisonError::into_inner);
        if put.is_empty() {
            return Ok(());
        }
        self.blobs.delete(run_id, &Deleting::Only(put)).await
    }
}

#[async_trait]
impl BlobStore for TakingBack<'_> {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        let put = self.blobs.put(run_id, size, bytes).await?;
        let mut all = self.put.lock().unwrap_or_else(PoisonError::into_inner);
        all.push(put.blob.clone());
        Ok(put)
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        self.blobs.get(run_id, blob, part).await
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        self.blobs.stat(run_id, blobs).await
    }

    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()> {
        self.blobs.delete(run_id, what).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.blobs.close(run_id).await
    }
}

/// A log store that spills: every value over its threshold goes to the
/// run's blobs as its event is appended, and an event still over
/// [`MAX_EVENT_BYTES`](super::spill::MAX_EVENT_BYTES) is answered
/// [`AppendError::TooLarge`] with nothing written.
///
/// Whoever appends writes its values inline, an
/// [`Executor`](crate::executor::Executor) among them, and only the node
/// that keeps the log decides what leaves it. So a node puts this in front
/// of its store, and outside a [`SealingLog`](crate::integrity::SealingLog),
/// since what is sealed is what is stored. A log reached over HTTP needs
/// none: its server spills.
#[derive(Clone)]
pub struct SpillingLog<L> {
    log: L,
    blobs: Option<Arc<dyn BlobStore>>,
    over: usize,
}

impl<L> SpillingLog<L> {
    /// `log` with its large values in `blobs`. With no blob store nothing
    /// is spilled, and an event over the limit is still refused.
    pub fn new(log: L, blobs: Option<Arc<dyn BlobStore>>) -> Self {
        Self {
            log,
            blobs,
            over: SPILL_OVER_BYTES,
        }
    }

    /// Spills every value of more JCS bytes than `bytes`, not
    /// [`SPILL_OVER_BYTES`]. At 0 every value is spilled.
    #[must_use]
    pub fn spill_over(mut self, bytes: usize) -> Self {
        self.over = bytes;
        self
    }
}

impl<L: LogStore> SpillingLog<L> {
    /// Whether the event the append goes after records that the run was
    /// erased whole, which is then its last.
    async fn erased_whole(&self, req: &AppendRequest) -> PortCall<bool> {
        let head = req.expected_seq.and_then(NonZeroU64::new);
        let Some(head) = head.filter(|_| !req.events.is_empty()) else {
            return Ok(false);
        };
        let read = ReadRequest::new(req.run_id.clone()).from_seq(head).limit(1);
        let last = self.log.read(read).await?;
        Ok(last.first().is_some_and(|event| {
            matches!(
                &event.payload,
                Payload::Decision(Decision::ValuesErased(ValuesErased { values: None, .. }))
            )
        }))
    }
}

fn parsed(event: serde_json::Value) -> PortCall<NewEvent> {
    serde_json::from_value(event)
        .map_err(|error| PortError::new("a spilled event does not parse").with_source(error))
}

/// Refuses an event no reader takes back, one nested too deep, say. Once its
/// value has left it the store sees nothing wrong, and the log it is written
/// to never reads again.
fn check_whole(event: &serde_json::Value) -> PortCall<()> {
    parse_new_event(event.clone()).map(drop).map_err(|error| {
        let message = format!("not an event a log takes: {error}");
        PortError::of(PortErrorKind::Refused, message).with_source(error)
    })
}

/// A put's refusal as the append answers it.
fn not_put(error: PutError) -> PortError {
    match error {
        PutError::Port(error) => error,
        // The run is closed, or the value is more than a blob may hold.
        error => PortError::of(PortErrorKind::Refused, error.to_string()).with_source(error),
    }
}

#[async_trait]
impl<L: LogStore> LogStore for SpillingLog<L> {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        if self.erased_whole(&req).await? {
            return Ok(AppendResult::Err(AppendError::RunErased));
        }
        let over = self.blobs.as_ref().map(|_| self.over);
        let events: Vec<_> = req.events.iter().map(to_json).collect();
        let large = |event| too_large(event, over, 0).is_some();
        if let Some(index) = events.iter().position(large) {
            let index = index as u64;
            return Ok(AppendResult::Err(AppendError::TooLarge { index }));
        }
        let Some(blobs) = self.blobs.as_deref() else {
            let events = events.into_iter().map(listing_bytes).map(parsed);
            let events = events.collect::<PortCall<_>>()?;
            return self.log.append(AppendRequest { events, ..req }).await;
        };
        events.iter().try_for_each(check_whole)?;
        let run_id = req.run_id.clone();
        let taking = TakingBack::new(blobs);
        let spilled = async {
            let mut spilled = Vec::with_capacity(events.len());
            for event in &events {
                spilled.push(parsed(spill(&taking, &run_id, event, self.over).await?)?);
            }
            Ok::<_, PutError>(spilled)
        };
        let events = match spilled.await {
            Ok(events) => events,
            Err(error) => {
                // The put that failed is what the caller is told of; a blob
                // left behind is one no event names.
                let _ = taking.unput(&run_id).await;
                return Err(not_put(error));
            }
        };
        // An append that failed may have been written, so what it names is
        // kept.
        let appended = self.log.append(AppendRequest { events, ..req }).await?;
        if matches!(appended, AppendResult::Err(_)) {
            taking.unput(&run_id).await?;
        }
        Ok(appended)
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

#[async_trait]
impl<L: NodeLog> NodeLog for SpillingLog<L> {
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

    use super::*;
    use crate::blobs::store::MemoryBlobs;
    use crate::ports::memory::MemoryLogStore;
    use crate::ports::PortErrorKind;

    fn append(expected: u64, events: &[(&str, Value)]) -> AppendRequest {
        let event = |(i, (kind, data)): (usize, &(&str, Value))| {
            let event = json!({
                "v": 1, "runId": "run-1", "id": format!("e{expected}-{i}"),
                "at": "2026-01-01T00:00:00.000Z",
                "actor": { "executorId": "a", "lease": 1 }, "kind": kind, "data": data,
            });
            serde_json::from_value(event).unwrap()
        };
        AppendRequest {
            run_id: Id::new("run-1").unwrap(),
            expected_seq: Some(expected),
            lease: 1,
            events: events.iter().enumerate().map(event).collect(),
        }
    }

    fn started(payload: &str) -> (&'static str, Value) {
        let trigger = json!({ "type": "t", "payload": payload });
        (
            "run.started",
            json!({ "directorRef": "d", "trigger": trigger }),
        )
    }

    async fn first(log: &impl LogStore) -> Value {
        let read = ReadRequest::new(Id::new("run-1").unwrap()).limit(1);
        to_json(&log.read(read).await.unwrap()[0])
    }

    #[tokio::test]
    async fn a_value_no_event_has_room_for_is_in_the_blobs() {
        let blobs = Arc::new(MemoryBlobs::default());
        let log = SpillingLog::new(MemoryLogStore::default(), Some(blobs.clone()));
        let payload = "x".repeat(300_000);
        let appended = log.append(append(0, &[started(&payload)])).await.unwrap();
        assert!(matches!(appended, AppendResult::Ok { head: 1, .. }));
        let event = first(&log).await;
        assert_eq!(event["data"]["trigger"]["payload"], "");
        let blob = event["blobs"][0]["blob"].as_str().unwrap();
        let run_id = Id::new("run-1").unwrap();
        let held = blobs.get(&run_id, blob, BlobPart::Content).await.unwrap();
        assert_eq!(
            held.unwrap().bytes,
            to_json(&payload).to_string().as_bytes()
        );
    }

    #[tokio::test]
    async fn what_a_refused_append_put_is_deleted() {
        let blobs = Arc::new(MemoryBlobs::default());
        let log = SpillingLog::new(MemoryLogStore::default(), Some(blobs.clone())).spill_over(0);
        let refused = log.append(append(3, &[started("a value")])).await.unwrap();
        assert_eq!(refused, AppendResult::Err(AppendError::SequenceConflict));
        assert_eq!(blobs.count(&Id::new("run-1").unwrap()), 0);
    }

    #[tokio::test]
    async fn an_event_too_large_as_stored_is_named_and_nothing_is_put() {
        let blobs = Arc::new(MemoryBlobs::default());
        let store = MemoryLogStore::default();
        let log = SpillingLog::new(store, Some(blobs.clone())).spill_over(1_000_000);
        let payload = "x".repeat(300_000);
        let events = [started("short"), started(&payload)];
        let refused = log.append(append(0, &events)).await.unwrap();
        assert_eq!(
            refused,
            AppendResult::Err(AppendError::TooLarge { index: 1 })
        );
        assert_eq!(blobs.count(&Id::new("run-1").unwrap()), 0);
    }

    #[tokio::test]
    async fn a_run_erased_whole_takes_nothing_more() {
        let log = SpillingLog::new(MemoryLogStore::default(), None);
        let events = [started("a"), ("values.erased", json!({}))];
        log.append(append(0, &events)).await.unwrap();
        let late = ("run.cancelled", json!({}));
        let refused = log.append(append(2, &[late])).await.unwrap();
        assert_eq!(refused, AppendResult::Err(AppendError::RunErased));
    }

    #[tokio::test]
    async fn an_event_no_reader_takes_back_is_refused_before_its_value_is_spilled() {
        let blobs = Arc::new(MemoryBlobs::default());
        let log = SpillingLog::new(MemoryLogStore::default(), Some(blobs.clone())).spill_over(0);
        let mut request = append(0, &[started("a value")]);
        let deep = (0..crate::event::MAX_DEPTH).fold(json!([1]), |inner, _| json!([inner]));
        let Payload::Decision(Decision::RunStarted(run)) = &mut request.events[0].payload else {
            panic!("a run.started");
        };
        run.trigger.payload = deep;
        let refused = log.append(request).await;
        assert_eq!(refused.unwrap_err().kind(), PortErrorKind::Refused);
        assert_eq!(blobs.count(&Id::new("run-1").unwrap()), 0);
    }

    #[tokio::test]
    async fn an_append_to_a_closed_run_says_no_retry_helps() {
        let blobs = Arc::new(MemoryBlobs::default());
        blobs.close(&Id::new("run-1").unwrap()).await.unwrap();
        let log = SpillingLog::new(MemoryLogStore::default(), Some(blobs)).spill_over(0);
        let refused = log.append(append(0, &[started("a value")])).await;
        assert_eq!(refused.unwrap_err().kind(), PortErrorKind::Refused);
    }
}
