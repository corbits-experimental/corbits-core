//! What a node asks of the stores beyond what an executor does. No binding
//! carries these to an executor.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use async_trait::async_trait;
use serde::Serialize;

use super::{Inbox, Lease, ListRunsRequest, LogStore, PortCall, WaitingRequest};
use crate::event::{Failure, Id, IsoTime, Name, NewInput};

/// A wait for a change of a store, which began when it was made and not
/// when it is first polled.
pub type Listening<'a> = Pin<Box<dyn Future<Output = PortCall<()>> + Send + 'a>>;

/// Runs by when their logs last changed. A page with a run has a cursor,
/// which a later call names to go on from there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunsPage {
    /// The runs, in the order asked for.
    pub run_ids: Vec<Id>,
    /// Where the next page goes on from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

/// A log store a node runs on.
#[async_trait]
pub trait NodeLog: LogStore {
    /// The `seq` of the run's last event, 0 for a run with none.
    ///
    /// # Cancellation
    ///
    /// It changes nothing, and may be dropped at any time.
    async fn head(&self, run_id: &Id) -> PortCall<u64>;

    /// The runs that have events, the one changed longest ago first unless
    /// `newest`. A cursor this store did not make is an error.
    ///
    /// # Cancellation
    ///
    /// It changes nothing, and may be dropped at any time.
    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage>;

    /// Deletes the run's events and the highest lease that appended them,
    /// so its head is 0 again. A run the store does not know is no error.
    ///
    /// # Cancellation
    ///
    /// Dropped, the run may have been deleted whole. A caller deletes it
    /// again to be sure.
    async fn delete(&self, run_id: &Id) -> PortCall<()>;
}

#[async_trait]
impl<T: NodeLog + ?Sized> NodeLog for Arc<T> {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        (**self).head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        (**self).list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        (**self).delete(run_id).await
    }
}

/// A run whose lease ran out, or was given back with work left.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Abandoned {
    /// The run no one holds.
    pub run_id: Id,
    /// The last lease it had.
    pub lease: u64,
    /// How long ago that lease ended.
    pub waited_ms: i64,
}

/// Who holds a run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    /// The executor that holds it.
    pub executor_id: Name,
    /// The number of its lease.
    pub lease: u64,
    /// When the lease runs out unless it is renewed.
    pub expires_at: IsoTime,
}

/// A lease store a node runs on.
#[async_trait]
pub trait NodeLease: Lease {
    /// The runs whose lease ran out or was given back `unfinished`, the
    /// longest abandoned first.
    ///
    /// # Cancellation
    ///
    /// It changes nothing, and may be dropped at any time.
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>>;

    /// Who holds the run now, if anyone does.
    ///
    /// # Cancellation
    ///
    /// It changes nothing, and may be dropped at any time.
    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>>;

    /// Returns once a run is abandoned at or after the call: its lease ran
    /// out, or was given back `unfinished`. It may return for nothing, so
    /// [`NodeLease::abandoned`] stays the truth.
    ///
    /// The wait begins with the call itself, before the future is polled.
    /// So a caller that listens first and then looks misses nothing:
    ///
    /// ```
    /// # use corbits_core::ports::{NodeLease, PortCall, WaitingRequest};
    /// # async fn next(lease: &dyn NodeLease, req: WaitingRequest) -> PortCall<()> {
    /// let changed = lease.listen();
    /// if lease.abandoned(req).await?.is_empty() {
    ///     changed.await?;
    /// }
    /// # Ok(())
    /// # }
    /// ```
    ///
    /// # Cancellation
    ///
    /// Dropped, it only stops listening.
    fn listen(&self) -> Listening<'_>;
}

/// A run with an input due that no one has acked.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    /// The run whose input waits.
    pub run_id: Id,
    /// How long ago its earliest input fell due.
    pub waited_ms: i64,
}

/// An inbox a node runs on.
#[async_trait]
pub trait NodeInbox: Inbox {
    /// Queues an input, due at `not_before` or now. An input whose id is
    /// queued already is taken and changes nothing.
    ///
    /// An input that is refused is not queued. A closed run refuses with
    /// the `run-closed` of [`RunClosed::failure`], and an inbox that decides
    /// who may send refuses with a code of its own, such as `denied`, which
    /// the sender is answered.
    ///
    /// [`RunClosed::failure`]: crate::blobs::store::RunClosed::failure
    ///
    /// # Cancellation
    ///
    /// Dropped, the input may have been queued. A caller pushes it again
    /// under the same id.
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), Failure>>;

    /// The runs with an input due, the longest waiting first.
    ///
    /// # Cancellation
    ///
    /// It changes nothing, and may be dropped at any time.
    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>>;

    /// Returns once an input falls due at or after the call, pushed or its
    /// time come. It may return for nothing, so [`NodeInbox::waiting`] stays
    /// the truth.
    ///
    /// The wait begins with the call itself, before the future is polled:
    /// a caller listens first and then looks, as [`NodeLease::listen`]
    /// shows.
    ///
    /// # Cancellation
    ///
    /// Dropped, it only stops listening.
    fn listen(&self) -> Listening<'_>;

    /// Drops the run's queue. It takes inputs again after.
    ///
    /// # Cancellation
    ///
    /// Dropped, the queue may have been dropped. A caller asks again to be
    /// sure.
    async fn delete(&self, run_id: &Id) -> PortCall<()>;

    /// Drops the run's queue and takes no more for it, for the store's life.
    /// A pull that waits on the run answers none at once.
    ///
    /// # Cancellation
    ///
    /// Dropped, the run may have been closed. A caller asks again to be
    /// sure.
    async fn close(&self, run_id: &Id) -> PortCall<()>;
}
