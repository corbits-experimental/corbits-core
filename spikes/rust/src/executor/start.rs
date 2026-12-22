//! `startRun` (§3.1): `run.started` alone at seq 1, under the run's lease.

use super::{Executor, ExecutorError};
use crate::event::decision::RunStarted;
use crate::event::{Actor, Decision, Id, NewEvent, Payload, FORMAT};
use crate::ports::{
    AcquireRequest, AcquireResult, AppendError, AppendRequest, AppendResult, ReleaseRequest,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartResult {
    Started,
    /// The run has a log already.
    Exists,
    /// The run was deleted, and its id is retired.
    Deleted,
    /// Another executor holds its lease.
    Busy,
}

impl Executor {
    pub async fn start(&self, run_id: &Id, duty: RunStarted) -> Result<StartResult, ExecutorError> {
        let options = &self.options;
        let acquire = AcquireRequest {
            run_id: run_id.clone(),
            executor_id: options.executor_id.clone(),
            ttl_ms: options.lease_ttl_ms,
        };
        let lease = match options.lease.acquire(acquire).await? {
            AcquireResult::Acquired { lease, .. } => lease,
            AcquireResult::Held { .. } => return Ok(StartResult::Busy),
            AcquireResult::Retired { .. } => return Ok(StartResult::Deleted),
        };
        let started = NewEvent {
            v: FORMAT,
            run_id: run_id.clone(),
            id: self.mint(),
            at: (options.clock)(),
            causation_id: None,
            actor: Actor {
                executor_id: options.executor_id.clone(),
                lease,
            },
            payload: Payload::Decision(Decision::RunStarted(duty)),
            prev: None,
            proof: None,
            blobs: None,
        };
        let append = AppendRequest {
            run_id: run_id.clone(),
            expected_seq: Some(0),
            lease,
            events: vec![started],
        };
        let appended = options.log_store.append(append).await;
        let release = ReleaseRequest {
            run_id: run_id.clone(),
            lease,
            unfinished: true,
            retire: false,
        };
        options.lease.release(release).await?;
        Ok(match appended? {
            AppendResult::Ok { .. } => StartResult::Started,
            AppendResult::Err(AppendError::SequenceConflict | AppendError::DuplicateEvent) => {
                StartResult::Exists
            }
            AppendResult::Err(_) => StartResult::Busy,
        })
    }
}
