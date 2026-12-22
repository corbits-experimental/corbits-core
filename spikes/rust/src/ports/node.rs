//! What a node asks of the stores beyond what an executor does (§4.1 to
//! §4.3). No binding carries these to an executor.

use async_trait::async_trait;
use serde::Serialize;

use super::{Inbox, Lease, LogStore, PortCall};
use crate::blobs::store::RunClosed;
use crate::event::{Id, IsoTime, Name, NewInput};
use crate::wire_shapes::{ListRunsRequest, WaitingRequest};

/// Runs by when their logs last changed. A page with a run has a cursor,
/// which a later call names to go on from there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunsPage {
    pub run_ids: Vec<Id>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[async_trait]
pub trait NodeLog: LogStore {
    async fn head(&self, run_id: &Id) -> PortCall<u64>;
    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage>;
    /// The run's events and the highest lease that appended them.
    async fn delete(&self, run_id: &Id) -> PortCall<()>;
}

/// A run whose lease ran out, or was given back with work left.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Abandoned {
    pub run_id: Id,
    pub lease: u64,
    pub waited_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub executor_id: Name,
    pub lease: u64,
    pub expires_at: IsoTime,
}

#[async_trait]
pub trait NodeLease: Lease {
    /// The longest abandoned first.
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>>;
    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>>;
    /// Returns once a run may have been abandoned.
    async fn listen(&self) -> PortCall<()>;
}

/// A run with an input due that no one has acked.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub run_id: Id,
    pub waited_ms: i64,
}

#[async_trait]
pub trait NodeInbox: Inbox {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), RunClosed>>;
    /// The longest waiting first.
    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>>;
    /// Returns once an input may be due.
    async fn listen(&self) -> PortCall<()>;
    async fn delete(&self, run_id: &Id) -> PortCall<()>;
    /// Drops the run's queue and takes no more for it.
    async fn close(&self, run_id: &Id) -> PortCall<()>;
}
