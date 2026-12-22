//! A node's operations over its stores: what each reads, in what order it
//! writes, and what it leaves for a repeat to finish. What they decide is
//! the verdicts' (`super::erase`, `super::start` and the rest).

mod duties;
mod first;
mod inputs;
mod remove;
mod settle;

use std::future::Future;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

pub use remove::Removal;
pub use settle::Look;

use super::duties::ChildTaken;
use super::LeaseAnswer;
use crate::blobs::spill::{fill, WrongBytes, SPILL_OVER_BYTES};
use crate::blobs::store::{random_bytes, BlobStore, RunClosed};
use crate::event::{parse_event, Event, Failure, Id, Name, FORMAT};
use crate::executor::Ids;
use crate::hex;
use crate::json::{object, to_json};
use crate::ports::{
    AcquireRequest, AcquireResult, AppendRequest, AppendResult, NodeInbox, NodeLease, NodeLog,
    PortCall, PortError, ReadRequest, ReleaseRequest,
};
use crate::state::{fold, RunState};
use crate::time::{system_clock, Clock};

/// How long a node holds a run to append its first events, or to end it.
const START_LEASE_TTL_MS: u64 = 5_000;

/// Why an operation has no answer. A repeat may have one.
#[derive(Debug, thiserror::Error)]
pub enum NodeError {
    #[error("aborted")]
    Aborted,
    #[error(transparent)]
    Port(#[from] PortError),
    #[error(transparent)]
    Closed(#[from] RunClosed),
    #[error(transparent)]
    Blobs(#[from] WrongBytes),
    #[error(transparent)]
    ChildTaken(#[from] ChildTaken),
    /// The node made an event that does not parse, from what it was given.
    #[error("{0}")]
    Invalid(String),
}

pub type Done<T> = Result<T, NodeError>;

/// A node: its stores, the name it leases runs and appends as, and how it
/// keeps values. Its clock stamps what it appends; how long a run waited
/// is the stores' to say.
#[derive(Clone)]
pub struct Node {
    pub executor_id: Name,
    pub log_store: Arc<dyn NodeLog>,
    pub lease: Arc<dyn NodeLease>,
    pub inbox: Arc<dyn NodeInbox>,
    pub blobs: Option<Arc<dyn BlobStore>>,
    pub clock: Clock,
    pub ids: Ids,
    pub lease_ttl_ms: u64,
    /// A value of more JCS bytes than this leaves its event for a blob.
    pub spill_over: usize,
}

/// An id no one else mints.
///
/// # Panics
///
/// When the system has no random source.
pub fn random_id() -> Id {
    let bytes: [u8; 16] = random_bytes();
    Id::new(hex::encode(&bytes)).expect("hex digits are id characters")
}

pub(super) fn run_id_of(value: &str) -> Result<Id, Failure> {
    Id::new(value).map_err(|error| Failure::new("invalid-request", format!("run id: {error}")))
}

/// A port's answer, unless the caller gives up first.
async fn asked<T>(stop: &CancellationToken, call: impl Future<Output = PortCall<T>>) -> Done<T> {
    tokio::select! {
        biased;
        () = stop.cancelled() => Err(NodeError::Aborted),
        answer = call => Ok(answer?),
    }
}

impl Node {
    pub fn new(
        executor_id: Name,
        log_store: Arc<dyn NodeLog>,
        lease: Arc<dyn NodeLease>,
        inbox: Arc<dyn NodeInbox>,
        blobs: Option<Arc<dyn BlobStore>>,
    ) -> Self {
        Self {
            executor_id,
            log_store,
            lease,
            inbox,
            blobs,
            clock: system_clock(),
            ids: Arc::new(random_id),
            lease_ttl_ms: START_LEASE_TTL_MS,
            spill_over: SPILL_OVER_BYTES,
        }
    }

    /// The run's log as stored, whole.
    async fn log(&self, run_id: &Id, stop: &CancellationToken) -> Done<Vec<Event>> {
        let req = ReadRequest {
            run_id: run_id.clone(),
            from_seq: None,
            limit: None,
        };
        asked(stop, self.log_store.read(req)).await
    }

    /// The run's state, its spilled values back in their places.
    pub async fn state(&self, run_id: &Id, stop: &CancellationToken) -> Done<RunState> {
        let events = self.log(run_id, stop).await?;
        let Some(blobs) = &self.blobs else {
            return Ok(fold(&events, None));
        };
        let stored: Vec<Value> = events.iter().map(to_json).collect();
        let held = |blob: &str| Some(blobs.get(run_id, blob, None, true)?.bytes);
        let (filled, _) = fill(&stored, held)?;
        let filled = filled.into_iter().map(parse_event);
        let filled: Result<Vec<Event>, _> = filled.collect();
        let filled = filled.map_err(|error| NodeError::Invalid(error.to_string()))?;
        Ok(fold(&filled, None))
    }

    async fn acquire(
        &self,
        run_id: &Id,
        ttl_ms: u64,
        stop: &CancellationToken,
    ) -> Done<LeaseAnswer> {
        let req = AcquireRequest {
            run_id: run_id.clone(),
            executor_id: self.executor_id.clone(),
            ttl_ms,
        };
        Ok(match asked(stop, self.lease.acquire(req)).await? {
            AcquireResult::Acquired { lease, .. } => LeaseAnswer::Held(lease),
            AcquireResult::Held { .. } => LeaseAnswer::Busy,
            AcquireResult::Retired { .. } => LeaseAnswer::Retired,
        })
    }

    /// Gives a lease back whatever came of the work, and whether or not
    /// its caller still waits. One the store did not take back runs out.
    async fn release(&self, run_id: &Id, lease: u64, unfinished: bool) {
        let release = ReleaseRequest {
            run_id: run_id.clone(),
            lease,
            unfinished,
            retire: false,
        };
        let _ = self.lease.release(release).await;
    }

    async fn append(
        &self,
        run_id: &Id,
        expected_seq: Option<u64>,
        lease: u64,
        events: Vec<Value>,
        stop: &CancellationToken,
    ) -> Done<AppendResult> {
        let events = events.into_iter().map(serde_json::from_value);
        let events: Result<Vec<_>, _> = events.collect();
        let req = AppendRequest {
            run_id: run_id.clone(),
            expected_seq,
            lease,
            events: events.map_err(|error| NodeError::Invalid(error.to_string()))?,
        };
        asked(stop, self.log_store.append(req)).await
    }

    /// An event of the node's from its kind, data and blobs.
    fn stamped(
        &self,
        run_id: &Id,
        lease: u64,
        draft: &Value,
        id: &Id,
        cause: Option<&Id>,
    ) -> Value {
        object([
            ("v", Some(json!(FORMAT))),
            ("runId", Some(json!(run_id))),
            ("id", Some(json!(id))),
            ("at", Some(json!((self.clock)()))),
            ("causationId", cause.map(|cause| json!(cause))),
            (
                "actor",
                Some(json!({ "executorId": self.executor_id, "lease": lease })),
            ),
            ("kind", draft.get("kind").cloned()),
            ("data", draft.get("data").cloned()),
            ("blobs", draft.get("blobs").cloned()),
        ])
    }
}
