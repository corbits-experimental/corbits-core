//! The run's lease while a node works under it.

use std::num::NonZeroU64;
use std::panic::resume_unwind;
use std::sync::Arc;

use tokio::runtime::Handle;
use tokio_util::sync::CancellationToken;

use super::{tidied, Node, NodeError};
use crate::event::Id;
use crate::node::LeaseAnswer;
use crate::ports::{AcquireRequest, AcquireResult, NodeLease, NodeLog, PortCall, ReleaseRequest};

/// How the node leaves the run, as far as it knows yet.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Left {
    /// With a log that may have work: an executor is to look.
    Unfinished,
    /// With nothing for an executor to do.
    Finished,
    /// With a log or without one: a call that would tell was not answered.
    Unknown,
}

/// A lease the node holds. It goes back however the work ends: by
/// [`release`](Self::release), or, when its caller drops the work, by a task
/// of its own.
pub(super) struct Held {
    lease: Arc<dyn NodeLease>,
    log_store: Arc<dyn NodeLog>,
    run_id: Id,
    pub number: u64,
    pub left: Left,
    returned: bool,
}

impl Held {
    /// Gives the lease back whatever came of the work, and whether or not
    /// its caller still waits. One the store did not take back runs out.
    pub async fn release(self, stop: &CancellationToken) {
        // Given up on, the lease is dropped, which asks once more.
        let _ = tidied(stop, self.give_back()).await;
    }

    async fn give_back(mut self) {
        if self.returned {
            return;
        }
        if self.left == Left::Unknown {
            let head = self.log_store.head(&self.run_id).await;
            self.left = match head {
                Ok(0) => Left::Finished,
                Ok(_) | Err(_) => Left::Unfinished,
            };
        }
        let _ = self.lease.release(self.request()).await;
        self.returned = true;
    }

    /// The lease went back already: its run was retired.
    pub fn retired(&mut self) {
        self.returned = true;
    }

    fn request(&self) -> ReleaseRequest {
        ReleaseRequest {
            run_id: self.run_id.clone(),
            lease: self.number,
            unfinished: self.left != Left::Finished,
            retire: false,
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        if self.returned {
            return;
        }
        // With no runtime left to ask in, the lease runs out by itself.
        if let Ok(runtime) = Handle::try_current() {
            let (lease, request) = (self.lease.clone(), self.request());
            runtime.spawn(async move { lease.release(request).await });
        }
    }
}

async fn acquired(
    lease: Arc<dyn NodeLease>,
    log_store: Arc<dyn NodeLog>,
    request: AcquireRequest,
) -> PortCall<Result<Held, LeaseAnswer>> {
    let run_id = request.run_id.clone();
    Ok(match lease.acquire(request).await? {
        AcquireResult::Acquired { lease: number, .. } => Ok(Held {
            lease,
            log_store,
            run_id,
            number,
            left: Left::Unknown,
            returned: false,
        }),
        AcquireResult::Held { .. } => Err(LeaseAnswer::Busy),
        AcquireResult::Retired => Err(LeaseAnswer::Retired),
    })
}

impl Node {
    /// Takes the run's lease, or answers why it has none. The call is a task
    /// of its own: once sent it is seen through, so a lease granted to a
    /// caller that gave up goes back at once.
    pub(super) async fn acquire(
        &self,
        run_id: &Id,
        ttl_ms: u64,
        stop: &CancellationToken,
    ) -> Result<Result<Held, LeaseAnswer>, NodeError> {
        if stop.is_cancelled() {
            return Err(NodeError::Aborted);
        }
        let request = AcquireRequest {
            run_id: run_id.clone(),
            executor_id: self.executor_id.clone(),
            ttl_ms: NonZeroU64::new(ttl_ms).unwrap_or(NonZeroU64::MIN),
        };
        let asking = acquired(self.lease.clone(), self.log_store.clone(), request);
        let asking = tokio::spawn(asking);
        let answer = tokio::select! {
            biased;
            () = stop.cancelled() => return Err(NodeError::Aborted),
            answer = asking => answer,
        };
        match answer {
            Ok(answer) => Ok(answer?),
            Err(error) if error.is_panic() => resume_unwind(error.into_panic()),
            // The runtime is shutting down.
            Err(_) => Err(NodeError::Aborted),
        }
    }
}
