//! A node's operations over its stores: what each reads, in what order it
//! writes, and what it leaves for a repeat to finish. What they decide is
//! the verdicts' (`super::erase`, `super::start` and the rest).

mod duties;
mod first;
mod inputs;
mod lease;
mod remove;
mod settle;
mod state;
#[cfg(test)]
mod tests;

use std::fmt;
use std::future::Future;
use std::num::NonZeroU64;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

pub use duties::Served;
pub use remove::Removal;
pub use settle::Look;

use super::duties::ChildTaken;
use super::erasure::WithErasure;
use super::kept::Kept;
use crate::blobs::spill::{WrongBytes, SPILL_OVER_BYTES};
use crate::blobs::store::{random_bytes, BlobStore, PutError, RunClosed};
use crate::blobs::writing::Writing;
use crate::cancelled::unless_cancelled;
use crate::event::{parse_new_event, Failure, Id, Name, NewEvent, NewInput, ParseError, FORMAT};
use crate::hex;
use crate::ids::Ids;
use crate::in_words::{in_words, shows};
use crate::json::object;
use crate::ports::{
    AppendRequest, AppendResult, NodeInbox, NodeLease, NodeLog, PortCall, PortError, PullRequest,
};
use crate::time::{system_clock, Clock};
use state::Folded;

/// How long a node holds a run to append its first events, or to end it.
const START_LEASE_TTL_MS: u64 = 5_000;

/// The most queued inputs looked through for what nobody took.
const UNHEARD_READ: NonZeroU64 = NonZeroU64::new(1_000).unwrap();

/// How long an operation that was stopped still waits for a store to take
/// back what it leaves: its lease, and blobs nothing names.
const STOP_GRACE: Duration = Duration::from_secs(1);

/// Why an operation did not do what it was asked.
#[derive(thiserror::Error)]
#[non_exhaustive]
pub enum NodeError {
    /// The node will not do it. The failure's code says why, for a caller
    /// to answer with: `no-such-run`, `run-live`, `invalid-request`. No
    /// repeat helps, but for `run-busy`.
    #[error("{}", .0.message)]
    Refused(Failure),
    /// The operation's `stop` was cancelled. A repeat finishes what it
    /// left.
    #[error("aborted")]
    Aborted,
    /// A store did not answer. A repeat may have better luck.
    #[error(transparent)]
    Port(#[from] PortError),
    /// The run was erased whole or deleted as the node worked on it.
    #[error(transparent)]
    Closed(#[from] RunClosed),
    /// The blob store holds other bytes than a blob's name says.
    #[error(transparent)]
    Blobs(#[from] WrongBytes),
    /// A blob the node puts itself was not taken.
    #[error(transparent)]
    Put(PutError),
    /// Erasing values deletes blobs, and the node was given none.
    #[error("erasing values takes the blob store that holds them, and the node has none")]
    NoBlobStore,
    /// A child the run spawned has the id of a run it did not start.
    #[error(transparent)]
    ChildTaken(#[from] ChildTaken),
    /// The node was asked for an event that is not one, by a duty its caller
    /// made.
    #[error("the node cannot write this event: {0}")]
    Event(#[source] ParseError),
    /// The run's log holds an event that does not read once its values are
    /// back in their places.
    #[error("run {run_id}'s event at seq {seq} does not read: {source}")]
    UnreadableLog {
        /// The run.
        run_id: Id,
        /// The event's seq.
        seq: u64,
        /// What is wrong with it.
        source: ParseError,
    },
}

/// In words, a refusal with its code. The text is for people, and may change in
/// any release.
impl fmt::Debug for NodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused(why) => fmt::Debug::fmt(why, f),
            error => in_words(f, error),
        }
    }
}

impl From<Failure> for NodeError {
    fn from(refused: Failure) -> Self {
        Self::Refused(refused)
    }
}

impl From<PutError> for NodeError {
    fn from(error: PutError) -> Self {
        match error {
            PutError::Closed(closed) => Self::Closed(closed),
            PutError::Port(error) => Self::Port(error),
            error => Self::Put(error),
        }
    }
}

/// A node: its stores, the name it leases runs and appends as, and how it
/// keeps values. Clones share its stores and what it has read of them.
///
/// Its clock stamps what it appends; how long a run waited is the stores'
/// to say.
///
/// Every operation runs in a tokio runtime with its time driver on, and
/// takes a token that stops it. One stopped, dropped or failed part of the
/// way may have written what it got to, and the same call made again
/// finishes it. The run's lease goes back at once in each case, unfinished
/// when an executor may have work on the run. A stopped operation waits for
/// that a second at most, should a store hang.
#[derive(Clone)]
pub struct Node {
    executor_id: Name,
    log_store: Arc<dyn NodeLog>,
    lease: Arc<dyn NodeLease>,
    inbox: Arc<dyn NodeInbox>,
    blobs: Option<Arc<WithErasure<Arc<dyn NodeLog>>>>,
    clock: Clock,
    ids: Ids,
    lease_ttl_ms: u64,
    spill_over: usize,
    states: Arc<Kept<Folded>>,
}

shows!(Node {
    executor_id,
    lease_ttl_ms,
    spill_over
});

/// An id no one else mints: a random UUID.
///
/// # Panics
///
/// When the system has no random source.
pub fn random_id() -> Id {
    let mut bytes: [u8; 16] = random_bytes();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(&bytes);
    let parts = [
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..],
    ];
    Id::new(parts.join("-")).expect("a UUID is an id")
}

/// What a call answers, unless the caller gives up first.
async fn unless_stopped<T>(
    stop: &CancellationToken,
    call: impl Future<Output = T>,
) -> Result<T, NodeError> {
    (unless_cancelled(stop, call).await).ok_or(NodeError::Aborted)
}

/// What a call that tidies up answers: it is made even when the caller gave
/// up, and `None` when it then takes longer than [`STOP_GRACE`].
async fn tidied<T>(stop: &CancellationToken, call: impl Future<Output = T>) -> Option<T> {
    let mut call = pin!(call);
    tokio::select! {
        biased;
        answer = &mut call => return Some(answer),
        () = stop.cancelled() => {}
    }
    tokio::time::timeout(STOP_GRACE, call).await.ok()
}

/// What came of an append or a push, once the blobs put for it are deleted
/// again, unless they are `named` by what a store holds or may hold. Its own
/// error is told before one of the deleting.
async fn settled<T>(
    came: Result<T, NodeError>,
    own: Writing<'_>,
    named: bool,
    stop: &CancellationToken,
) -> Result<T, NodeError> {
    if named {
        return came;
    }
    let taken = tidied(stop, own.take_back()).await;
    let came = came?;
    taken.ok_or(NodeError::Aborted)??;
    Ok(came)
}

/// A port's answer, unless the caller gives up first.
async fn asked<T>(
    stop: &CancellationToken,
    call: impl Future<Output = PortCall<T>>,
) -> Result<T, NodeError> {
    Ok(unless_stopped(stop, call).await??)
}

impl Node {
    /// A node over these stores, acting as `executor_id`, a name no
    /// executor has.
    ///
    /// With no blob store every value stays in its event, so a start or an
    /// input over the size an event may be is refused, and no value can be
    /// erased. The node reads `blobs` through a
    /// [`WithErasure`] of its own.
    pub fn new(
        executor_id: Name,
        log_store: Arc<dyn NodeLog>,
        lease: Arc<dyn NodeLease>,
        inbox: Arc<dyn NodeInbox>,
        blobs: Option<Arc<dyn BlobStore>>,
    ) -> Self {
        let blobs = blobs.map(|blobs| Arc::new(WithErasure::new(blobs, log_store.clone())));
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
            states: Arc::default(),
        }
    }

    /// Stamps events by `clock`, not the system's.
    #[must_use]
    pub fn with_clock(mut self, clock: Clock) -> Self {
        self.clock = clock;
        self
    }

    /// Mints event ids, and the ids of runs given none, by `ids`, not
    /// [`random_id`].
    #[must_use]
    pub fn with_ids(mut self, ids: Ids) -> Self {
        self.ids = ids;
        self
    }

    /// Holds a run it starts, forks or settles for at most `ttl`, not 5 s.
    /// A removal always takes 30 s.
    #[must_use]
    pub fn with_lease_ttl(mut self, ttl: Duration) -> Self {
        self.lease_ttl_ms = u64::try_from(ttl.as_millis()).unwrap_or(u64::MAX).max(1);
        self
    }

    /// Moves every value of more JCS bytes than `bytes` out of its event
    /// into a blob, not only one of over [`SPILL_OVER_BYTES`]. At 0 every
    /// value of a run is erasable.
    #[must_use]
    pub fn spill_over(mut self, bytes: usize) -> Self {
        self.spill_over = bytes;
        self
    }

    /// The name it leases runs and appends as.
    pub fn executor_id(&self) -> &Name {
        &self.executor_id
    }

    /// Its blobs, those a log says are erased absent.
    fn blob_store(&self) -> Option<&dyn BlobStore> {
        self.blobs.as_deref().map(|blobs| blobs as &dyn BlobStore)
    }

    /// The blobs of an event the node writes into the run itself.
    fn writing<'a>(&'a self, run_id: &'a Id) -> Writing<'a> {
        Writing::new(self.blob_store(), run_id, self.spill_over)
    }

    /// The first `max` inputs queued for the run that are due.
    async fn queued(
        &self,
        run_id: &Id,
        max: NonZeroU64,
        stop: &CancellationToken,
    ) -> Result<Vec<NewInput>, NodeError> {
        let req = PullRequest::new(run_id.clone(), max);
        asked(stop, self.inbox.pull(req)).await
    }

    /// The kinds of the inputs that are due and in no one's hands yet, in
    /// their order: those of timers, which nobody sent, left out.
    pub(crate) async fn unheard(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<Vec<String>, NodeError> {
        let queued = self.queued(run_id, UNHEARD_READ, stop).await?;
        let kinds = queued.iter().map(|input| input.kind().to_owned());
        Ok(kinds.filter(|kind| kind != "input.timer").collect())
    }

    async fn append(
        &self,
        run_id: &Id,
        expected_seq: Option<u64>,
        lease: u64,
        events: Vec<NewEvent>,
        stop: &CancellationToken,
    ) -> Result<AppendResult, NodeError> {
        let req = AppendRequest {
            run_id: run_id.clone(),
            expected_seq,
            lease,
            events,
        };
        asked(stop, self.log_store.append(req)).await
    }

    /// An event of the node's as JSON, from its kind, data and blobs.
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

/// The node's events read as events, before any of them is sent.
fn events_of(stamped: impl IntoIterator<Item = Value>) -> Result<Vec<NewEvent>, NodeError> {
    let read = stamped.into_iter().map(parse_new_event);
    read.collect::<Result<_, _>>().map_err(NodeError::Event)
}
