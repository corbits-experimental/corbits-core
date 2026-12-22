//! The executor (§5.1): drives a director over the ports, holding the run's
//! lease, appending to its log and calling its driven ports.

mod batch;
mod call;
mod cycle;
mod lease;
mod run;
mod start;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::RwLock;
use tokio_util::sync::CancellationToken;

pub use start::StartResult;

use crate::blobs::store::BlobStore;
use crate::director::{Directors, Resolver};
use crate::event::{Failure, Id, Name};
use crate::ports::driven::{DrivenPorts, ModuleAdapter};
use crate::ports::{Inbox, Lease, LogStore, PortError};
use crate::time::{system_clock, Clock};

/// Mints the ids of events and intents; each must be new to every log.
pub type Ids = Arc<dyn Fn() -> Id + Send + Sync>;

pub struct ExecutorOptions {
    pub executor_id: Name,
    pub log_store: Arc<dyn LogStore>,
    pub lease: Arc<dyn Lease>,
    pub inbox: Arc<dyn Inbox>,
    /// The run's bytes and spilled values. Without one, a log that names a
    /// value its state still holds is refused.
    pub blobs: Option<Arc<dyn BlobStore>>,
    pub driven: DrivenPorts,
    /// What serves each module's ops, by the module's name.
    pub modules: HashMap<String, Arc<dyn ModuleAdapter>>,
    pub directors: Arc<dyn Resolver>,
    pub lease_ttl_ms: u64,
    /// Stamps each event's `at`.
    pub clock: Clock,
    /// Its own ids when none is given.
    pub ids: Option<Ids>,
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
            blobs: None,
            driven: DrivenPorts::default(),
            modules: HashMap::new(),
            directors: Arc::new(Directors::default()),
            lease_ttl_ms: 30_000,
            clock: system_clock(),
            ids: None,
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
    /// This executor cannot take the run as it stands: `refusal` says why.
    Refused,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RunResult {
    pub status: RunOutcome,
    pub head: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refusal: Option<Failure>,
}

#[derive(Debug, thiserror::Error)]
pub enum ExecutorError {
    #[error("the executor was stopped")]
    Stopped,
    #[error("a port failed: {0}")]
    Port(#[from] PortError),
    /// Code the executor was given, or its own, broke what it must keep.
    #[error("{0}")]
    Broken(String),
}

pub struct Executor {
    options: ExecutorOptions,
    halt: CancellationToken,
    /// Held shared by each `run` in progress, so `stop` can wait them out.
    running: RwLock<()>,
    /// Sealed envelopes by hash, kept beside the log and never in it.
    envelopes: Arc<Mutex<HashMap<String, String>>>,
    /// The state each run was left in, so the next `run` reads what is new.
    states: Mutex<HashMap<Id, run::Kept>>,
    /// Leases of its own it could not confirm released or renewed.
    leases: Arc<Mutex<HashMap<Id, u64>>>,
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
            envelopes: Arc::default(),
            states: Mutex::default(),
            leases: Arc::default(),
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
        self.take(run_id).await
    }

    /// Halts every run in progress, and returns once each has returned
    /// `lost`, its calls aborted. Every `run` after it fails.
    pub async fn stop(&self) {
        self.halt.cancel();
        let _halted = self.running.write().await;
    }

    /// An event or intent id no other executor mints.
    fn mint(&self) -> Id {
        if let Some(ids) = &self.options.ids {
            return ids();
        }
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
}
