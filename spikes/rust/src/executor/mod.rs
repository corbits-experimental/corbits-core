//! The executor (§5.1): drives a director over the ports, holding the run's
//! lease, appending to its log and calling its driven ports.

mod batch;
mod call;
mod cycle;
mod start;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::RwLock;
use tokio_util::sync::CancellationToken;

pub use start::StartResult;

use crate::director::Directors;
use crate::event::{Actor, Id, Name, NewEvent, Payload, FORMAT};
use crate::ports::driven::DrivenPorts;
use crate::ports::{Inbox, Lease, LogStore, PortError};
use crate::time::{system_clock, Clock};

pub struct ExecutorOptions {
    pub executor_id: Name,
    pub log_store: Arc<dyn LogStore>,
    pub lease: Arc<dyn Lease>,
    pub inbox: Arc<dyn Inbox>,
    pub driven: DrivenPorts,
    pub directors: Directors,
    pub lease_ttl_ms: u64,
    /// Stamps each event's `at`.
    pub clock: Clock,
    /// Set only on a node that is the sole executor of its runs: a run whose
    /// ref it holds at no version is failed `director-not-found`, not left
    /// for another executor (§5.1 step 2).
    pub fail_unresolved: bool,
}

impl ExecutorOptions {
    /// Options with no driven ports, no directors, the system's clock and a
    /// lease of 30 seconds.
    pub fn new(
        executor_id: Name,
        log_store: Arc<dyn LogStore>,
        lease: Arc<dyn Lease>,
        inbox: Arc<dyn Inbox>,
    ) -> Self {
        Self {
            executor_id,
            log_store,
            lease,
            inbox,
            driven: DrivenPorts::default(),
            directors: Directors::default(),
            lease_ttl_ms: 30_000,
            clock: system_clock(),
            fail_unresolved: false,
        }
    }
}

/// How far `run` took a run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunOutcome {
    /// It ended, and every call of it was answered.
    Done,
    /// It waits on the world: an input, a timer or a person.
    Idle,
    /// Another executor holds its lease.
    Busy,
    /// Its lease was lost, or the executor was stopped.
    Lost,
    /// No director this executor holds decides it.
    Unresolved,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RunResult {
    pub status: RunOutcome,
    pub head: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum ExecutorError {
    #[error("the executor was stopped")]
    Stopped,
    #[error("a port failed: {0}")]
    Port(#[from] PortError),
}

pub struct Executor {
    options: ExecutorOptions,
    halt: CancellationToken,
    /// Held shared by each `run` in progress, so `stop` can wait them out.
    running: RwLock<()>,
    /// Sealed envelopes by hash, kept beside the log and never in it
    ///.
    envelopes: Mutex<HashMap<String, String>>,
    minted: AtomicU64,
    epoch: u128,
}

impl Executor {
    pub fn new(options: ExecutorOptions) -> Self {
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        Self {
            options,
            halt: CancellationToken::new(),
            running: RwLock::new(()),
            envelopes: Mutex::default(),
            minted: AtomicU64::new(0),
            epoch,
        }
    }

    /// Takes one run as far as it can go now.
    pub async fn run(&self, run_id: &Id) -> Result<RunResult, ExecutorError> {
        let _running = self.running.read().await;
        if self.halt.is_cancelled() {
            return Err(ExecutorError::Stopped);
        }
        cycle::Cycle::open(self, run_id.clone()).await
    }

    /// Halts every run in progress, and returns once each has returned
    /// `lost`, its calls aborted. Every `run` after it fails.
    pub async fn stop(&self) {
        self.halt.cancel();
        let _halted = self.running.write().await;
    }

    pub fn directors(&self) -> &Directors {
        &self.options.directors
    }

    /// An event or intent id no other executor mints.
    fn mint(&self) -> Id {
        let n = self.minted.fetch_add(1, Ordering::Relaxed);
        // A name's `/` is no id character, and a name may be longer than an
        // id has room for beside the epoch and the counter.
        let prefix: String = (self.options.executor_id.chars())
            .take(64)
            .map(|c| if c == '/' { '_' } else { c })
            .collect();
        Id::new(format!("{prefix}-{:x}-{n}", self.epoch))
            .expect("a name's characters, a hex number and a counter make an id")
    }

    /// The envelope of every event this executor appends to `run_id` under
    /// `lease`.
    fn stamp(&self, run_id: &Id, lease: u64) -> Stamp<'_> {
        Stamp {
            executor: self,
            run_id: run_id.clone(),
            actor: Actor {
                executor_id: self.options.executor_id.clone(),
                lease,
            },
        }
    }
}

/// Fills an event's envelope: the run, a fresh id, the time and the actor.
struct Stamp<'a> {
    executor: &'a Executor,
    run_id: Id,
    actor: Actor,
}

impl Stamp<'_> {
    fn event(&self, payload: Payload, causation_id: Option<Id>) -> NewEvent {
        NewEvent {
            v: FORMAT,
            run_id: self.run_id.clone(),
            id: self.executor.mint(),
            at: (self.executor.options.clock)(),
            causation_id,
            actor: self.actor.clone(),
            payload,
            prev: None,
            proof: None,
            blobs: None,
        }
    }

    fn mint(&self) -> Id {
        self.executor.mint()
    }
}
