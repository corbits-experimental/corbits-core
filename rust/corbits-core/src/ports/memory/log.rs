//! Each run's log in memory, and the runs by when they last changed.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::ops::Bound;
use std::sync::{Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;

use super::{index, within_bytes};
use crate::event::text::Labels;
use crate::event::{Decision, Event, Id, NewEvent, Payload};
use crate::json::{jcs_bytes, to_json};
use crate::ports::log::{append_verdict, check_append, LogFacts};
use crate::ports::{
    AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall, PortError,
    PortErrorKind, ReadRequest, RunsPage,
};

#[derive(Default)]
struct RunLog {
    events: Vec<Event>,
    seqs: HashMap<Id, u64>,
    lease: Option<u64>,
    /// Its place among the store's appends, when it has events.
    changed: u64,
    ended: bool,
}

impl RunLog {
    fn labels(&self) -> Option<&Labels> {
        match &self.events.first()?.payload {
            Payload::Decision(Decision::RunStarted(started)) => started.labels.as_ref(),
            _ => None,
        }
    }

    fn has_labels(&self, asked: Option<&Labels>) -> bool {
        let held = |label| {
            self.labels()
                .is_some_and(|held| held.iter().any(|h| h == label))
        };
        asked.is_none_or(|asked| asked.iter().all(held))
    }

    fn head(&self) -> u64 {
        self.events.len() as u64
    }

    fn push(&mut self, event: NewEvent) {
        let seq = self.head() + 1;
        self.seqs.insert(event.id.clone(), seq);
        self.ended |= matches!(&event.payload, Payload::Decision(made) if made.is_terminal());
        self.events.push(Event { seq, event });
    }
}

#[derive(Default)]
struct Logs {
    runs: HashMap<Id, RunLog>,
    /// The runs with events, by when each last changed.
    order: BTreeMap<u64, Id>,
    appends: u64,
}

/// Each run's log, in memory.
///
/// It keeps every event as it is given one. A node or an executor whose
/// values may be large puts a
/// [`SpillingLog`](crate::blobs::spilling::SpillingLog) in front of it.
#[derive(Default)]
pub struct MemoryLogStore(Mutex<Logs>);

impl fmt::Debug for MemoryLogStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The events hold what users said.
        f.debug_struct("MemoryLogStore").finish_non_exhaustive()
    }
}

impl MemoryLogStore {
    /// A store of no logs.
    pub fn new() -> Self {
        Self::default()
    }

    fn logs(&self) -> MutexGuard<'_, Logs> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait]
impl LogStore for MemoryLogStore {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        check_append(&req).map_err(|issues| {
            let message = format!("not an append a store takes: {issues}");
            PortError::of(PortErrorKind::Refused, message)
        })?;
        let mut logs = self.logs();
        let logs = &mut *logs;
        let held = logs.runs.get(&req.run_id);
        let facts = LogFacts {
            head: held.map_or(0, RunLog::head),
            current: held.and_then(|log| log.lease),
            placed: &|id| held?.seqs.get(id).copied(),
        };
        if let Some(answer) = append_verdict(&facts, &req) {
            return Ok(answer);
        }
        let log = logs.runs.entry(req.run_id.clone()).or_default();
        log.lease = Some(req.lease);
        if !req.events.is_empty() {
            logs.appends += 1;
            logs.order.remove(&log.changed);
            logs.order.insert(logs.appends, req.run_id);
            log.changed = logs.appends;
        }
        for event in req.events {
            log.push(event);
        }
        Ok(AppendResult::Ok {
            head: log.head(),
            owed: false,
        })
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        let logs = self.logs();
        let from = index(req.from_seq.map_or(0, |seq| seq.get() - 1));
        let limit = req.limit.map_or(usize::MAX, index);
        let events = logs.runs.get(&req.run_id).map(|log| log.events.iter());
        let events = events.into_iter().flatten().skip(from).take(limit);
        let size = |event: &&Event| jcs_bytes(&to_json(*event));
        Ok(within_bytes(events, req.max_bytes, size).cloned().collect())
    }
}

#[async_trait]
impl NodeLog for MemoryLogStore {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        Ok(self.logs().runs.get(run_id).map_or(0, RunLog::head))
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        let from = req.cursor.as_ref().map(|cursor| cursor.parse::<u64>());
        let from = from.transpose().map_err(|error| {
            let message = "the cursor is none of this store's";
            PortError::of(PortErrorKind::Refused, message).with_source(error)
        })?;
        let logs = self.logs();
        let past = from.map_or(Bound::Unbounded, Bound::Excluded);
        let runs: Box<dyn Iterator<Item = (&u64, &Id)>> = if req.newest {
            Box::new(logs.order.range((Bound::Unbounded, past)).rev())
        } else {
            Box::new(logs.order.range((past, Bound::Unbounded)))
        };
        let asked = |run_id: &Id| {
            let log = logs.runs.get(run_id);
            log.is_some_and(|log| !(req.live && log.ended) && log.has_labels(req.labels.as_ref()))
        };
        let limit = req.limit.map_or(usize::MAX, |limit| index(limit.get()));
        let runs = runs.filter(|(_, run_id)| asked(run_id)).take(limit);
        let (places, run_ids): (Vec<u64>, Vec<Id>) = runs
            .map(|(changed, run_id)| (*changed, run_id.clone()))
            .unzip();
        Ok(RunsPage {
            cursor: places.last().map(ToString::to_string),
            run_ids,
        })
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        let mut logs = self.logs();
        if let Some(log) = logs.runs.remove(run_id) {
            logs.order.remove(&log.changed);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use serde_json::json;

    use super::*;
    use crate::ports::AppendError;

    fn run(id: &str) -> Id {
        Id::new(id).unwrap()
    }

    fn started(run_id: &str) -> NewEvent {
        let trigger = json!({ "type": "t", "payload": 1 });
        serde_json::from_value(json!({
            "v": 1, "runId": run_id, "id": format!("{run_id}-1"),
            "at": "2026-01-01T00:00:00.000Z", "actor": { "executorId": "a", "lease": 1 },
            "kind": "run.started", "data": {
                "directorRef": "d", "trigger": trigger, "labels": { "run": run_id },
            },
        }))
        .unwrap()
    }

    async fn holding(run_ids: &[&str]) -> MemoryLogStore {
        let store = MemoryLogStore::new();
        for id in run_ids {
            let append = AppendRequest::new(run(id), 1, 0, vec![started(id)]);
            store.append(append).await.unwrap().into_result().unwrap();
        }
        store
    }

    #[tokio::test]
    async fn an_append_no_store_may_take_writes_nothing() {
        let store = MemoryLogStore::new();
        let mut unplaced = AppendRequest::new(run("r"), 1, 0, vec![started("r")]);
        unplaced.expected_seq = None;
        assert!(store.append(unplaced).await.is_err());
        let mut other = AppendRequest::new(run("s"), 1, 0, vec![started("r")]);
        assert!(store.append(other.clone()).await.is_err());
        other.run_id = run("r");
        other.expected_seq = Some(u64::MAX);
        let refused = store.append(other).await.unwrap();
        assert_eq!(refused, AppendResult::Err(AppendError::SequenceConflict));
        assert_eq!(store.head(&run("r")).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn a_read_keeps_to_its_bytes_and_never_answers_none_for_them() {
        let store = holding(&["r"]).await;
        let read = ReadRequest::new(run("r")).max_bytes(NonZeroU64::MIN);
        assert_eq!(store.read(read).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn runs_are_listed_by_when_they_changed_a_page_at_a_time() {
        let store = holding(&["a", "b", "c", "d"]).await;
        store.delete(&run("b")).await.unwrap();
        let mut req = ListRunsRequest {
            limit: NonZeroU64::new(2),
            ..ListRunsRequest::default()
        };
        let page = store.list_runs(req.clone()).await.unwrap();
        assert_eq!(page.run_ids, [run("a"), run("c")]);
        req.cursor = page.cursor;
        let rest = store.list_runs(req.clone()).await.unwrap();
        assert_eq!(rest.run_ids, [run("d")]);
        req.newest = true;
        req.cursor = Some(u64::MAX.to_string());
        let newest = store.list_runs(req).await.unwrap();
        assert_eq!(newest.run_ids, [run("d"), run("c")]);
        let labelled = json!({ "labels": { "run": "c" } });
        let labelled = serde_json::from_value(labelled).unwrap();
        let found = store.list_runs(labelled).await.unwrap();
        assert_eq!(found.run_ids, [run("c")]);
    }

    #[tokio::test]
    async fn a_cursor_of_another_store_is_refused_for_good() {
        let store = holding(&["a"]).await;
        let req = ListRunsRequest {
            cursor: Some("elsewhere".into()),
            ..ListRunsRequest::default()
        };
        let refused = store.list_runs(req).await.unwrap_err();
        assert_eq!(refused.kind(), PortErrorKind::Refused);
    }

    #[tokio::test]
    async fn an_event_no_reader_takes_back_is_refused() {
        let store = MemoryLogStore::new();
        let mut event = started("r");
        event.actor.lease = NonZeroU64::MAX;
        let append = AppendRequest::new(run("r"), 1, 0, vec![event]);
        assert!(store.append(append).await.is_err());
        assert_eq!(store.head(&run("r")).await.unwrap(), 0);
    }
}
