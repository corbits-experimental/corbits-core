//! The executor (§5.1): drives a director over the ports, holding the run's
//! lease, appending to its log and calling its driven ports.

mod batch;
mod builder;
mod call;
mod cycle;
pub(crate) mod guard;
mod kept;
mod lease;
pub(crate) mod rehearsal;
mod run;
#[cfg(test)]
mod tests;

pub use builder::ExecutorBuilder;

use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use tokio::sync::RwLock;
use tokio::task::JoinError;
use tokio_util::sync::CancellationToken;

use crate::blobs::spill::WrongBytes;
use crate::blobs::store::{random_bytes, BlobStore};
use crate::director::{Directors, Resolver};
use crate::event::{Failure, Id, Name, ParseError};
use crate::hex;
use crate::in_words::debug_in_words;
use crate::ports::driven::{DrivenPorts, ModuleAdapter};
use crate::ports::{Inbox, Lease, LogStore, PortError};
use crate::state::RunStatus;
use crate::time::{system_clock, Clock};

/// The most sealed envelopes an executor holds. One it let go is answered
/// `envelope-lost`, and sealed again.
const MOST_ENVELOPES: usize = 10_000;

/// The longest lease asked for: an instant past it may be none the runtime
/// can count to.
const LONGEST_LEASE: Duration = Duration::from_secs(365 * 24 * 60 * 60);

/// Mints the ids of events and intents; each must be new to every log.
pub type Ids = Arc<dyn Fn() -> Id + Send + Sync>;

/// Ids no one else mints: 128 random bits, then a counter.
fn unique_ids() -> Ids {
    let prefix = hex::encode(&random_bytes::<16>());
    let minted = AtomicU64::new(0);
    Arc::new(move || {
        let n = minted.fetch_add(1, Ordering::Relaxed);
        Id::new(format!("{prefix}-{n}")).expect("hex digits and a counter make an id")
    })
}

/// What an executor runs with, which [`Executor::builder`] fills in. Public
/// for the conformance harness, which sets what the builder does not offer.
#[doc(hidden)]
#[derive(Clone)]
#[non_exhaustive]
pub struct ExecutorOptions {
    /// Who it leases runs and appends as. No other executor may have it.
    pub executor_id: Name,
    /// The runs' logs, which it reads and appends to. It must refuse an
    /// append under an older lease than the run's newest.
    pub log_store: Arc<dyn LogStore>,
    /// Who holds each run: the store every executor of these runs shares.
    pub lease: Arc<dyn Lease>,
    /// The inputs queued for each run. One is taken out once it is recorded.
    pub inbox: Arc<dyn Inbox>,
    /// The runs' blobs, where a port's bytes and the values that left the
    /// log are. Without one, a run whose state needs such a value is
    /// refused. The executor appends every value inline: a `log_store` in
    /// this process must spill them itself, as a
    /// [`SpillingLog`](crate::blobs::spilling::SpillingLog) does.
    pub blobs: Option<Arc<dyn BlobStore>>,
    /// What serves the calls directors issue, by port.
    pub driven: DrivenPorts,
    /// What serves each module's ops, by the module's name.
    pub modules: HashMap<String, Arc<dyn ModuleAdapter>>,
    /// The directors it decides runs with.
    pub directors: Arc<dyn Resolver>,
    /// How long a lease holds without a renewal. The executor renews at half
    /// of it. Counted in whole milliseconds: at least one, at most a year.
    pub lease_ttl: Duration,
    /// How long a run at rest keeps its lease and waits for an input before
    /// `run` answers [`RunOutcome::Idle`]: a person's next message is then
    /// taken at once. Zero lets it go at once.
    pub linger: Duration,
    /// The most unfinished runs whose state is kept in memory, the one used
    /// longest ago out first. A run it keeps nothing of is read again from
    /// the start of its log.
    pub kept_runs: usize,
    /// Stamps each event's `at`.
    pub clock: Clock,
    /// Mints the ids of the events and intents it writes: unique ones
    /// unless given.
    pub ids: Ids,
    /// Set only on a node that is the sole executor of its runs: a run whose
    /// ref it holds at no version is failed `director-not-found`, not left
    /// for another executor (§5.1 step 2).
    pub fail_unresolved: bool,
    /// The tools are those the directors carry, and no others: what a director
    /// does not carry is then known not to be there.
    pub(crate) only_carried: bool,
}

impl ExecutorOptions {
    /// Options with no driven ports, no directors, no blobs, the system's
    /// clock, a lease of 30 seconds, no linger and 10,000 kept runs.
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
            lease_ttl: Duration::from_secs(30),
            linger: Duration::ZERO,
            kept_runs: 10_000,
            clock: system_clock(),
            ids: unique_ids(),
            fail_unresolved: false,
            only_carried: false,
        }
    }
}

/// How far `run` took a run.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum RunOutcome {
    /// It ended so, and every call of it was answered.
    Done(RunStatus),
    /// It waits on the world: an input, a timer or a person.
    Idle,
    /// Another executor holds its lease.
    Busy,
    /// Its lease was lost, or the executor was stopped.
    Lost,
    /// No director this executor holds decides it.
    Unresolved {
        /// The ref of the one that does.
        director: String,
    },
    /// This executor cannot take the run as it stands, and why.
    Refused(Failure),
}

impl RunOutcome {
    /// Its name, as a [`RunResult`]'s `status` has it in JSON.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Done(_) => "done",
            Self::Idle => "idle",
            Self::Busy => "busy",
            Self::Lost => "lost",
            Self::Unresolved { .. } => "unresolved",
            Self::Refused(_) => "refused",
        }
    }
}

/// What one `run` came to. As JSON it is `{ status, head, refusal? }`.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct RunResult {
    /// How far the run was taken.
    pub status: RunOutcome,
    /// The seq of the last event of its log this executor knows of: 0 when
    /// it read none.
    pub head: u64,
}

impl Serialize for RunResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut result = serializer.serialize_map(None)?;
        result.serialize_entry("status", self.status.as_str())?;
        result.serialize_entry("head", &self.head)?;
        if let RunOutcome::Refused(refusal) = &self.status {
            result.serialize_entry("refusal", refusal)?;
        }
        result.end()
    }
}

/// Why a `run` answered nothing. Each message says its cause, which is the
/// error's source too.
#[derive(thiserror::Error)]
#[non_exhaustive]
pub enum ExecutorError {
    /// It was stopped before it held the run's lease.
    #[error("the executor was stopped")]
    Stopped,
    /// A store could not answer. The run is as its log says.
    #[error("a store did not answer: {0}")]
    Port(#[from] PortError),
    /// The log store answered events that are not the run's from `seq` on:
    /// another run's, or some missing.
    #[error("the log store answered run {run_id} with events that do not go on from seq {seq}")]
    WrongLog {
        /// The run that was read.
        run_id: Id,
        /// The first seq whose event is not the one expected.
        seq: u64,
    },
    /// An event of the run does not parse once its values are back in place.
    #[error("the event of run {run_id} at seq {seq} does not parse: {source}")]
    UnreadableEvent {
        /// The run the event is of.
        run_id: Id,
        /// Where in its log the event is.
        seq: u64,
        /// What of the event no shape takes.
        #[source]
        source: ParseError,
    },
    /// The blob store answered other bytes than a blob's name says.
    #[error("a value of run {run_id} is not what its log names: {source}")]
    WrongBytes {
        /// The run whose log, or a queued input, names the blob.
        run_id: Id,
        /// Which blob.
        #[source]
        source: WrongBytes,
    },
    /// A module's own code failed, or panicked, on an event of the run.
    #[error("a module failed on the event of run {run_id} at seq {seq}: {source}")]
    Module {
        /// The run the event is of.
        run_id: Id,
        /// The event's place in the log, or the one it would have had: a run
        /// also fails on an event not appended yet.
        seq: u64,
        /// The module's own error, or what it panicked with.
        #[source]
        source: Box<dyn Error + Send + Sync>,
    },
    /// A port answered what the run cannot take: no outcome is recorded.
    #[error("the outcome of {kind} rejected: {message}")]
    IllegalOutcome {
        /// The kind of the intent that was answered.
        kind: String,
        /// The transition rule the outcome breaks, in words.
        message: String,
    },
    /// A call's task did not finish: the runtime is shutting down.
    #[error("a call did not finish: {0}")]
    CallFailed(#[source] JoinError),
    /// An event the executor makes itself was rejected, which is a bug in
    /// this crate.
    #[error("{kind} rejected: {message}")]
    OwnEvent {
        /// The kind of the event.
        kind: String,
        /// Why the log cannot take it.
        message: String,
    },
}

debug_in_words!(ExecutorError);

/// Takes runs as far as they go, any number at once: it leases a run, asks
/// the run's director what to do on each input and answer, appends that to
/// the log and calls the ports it asks.
///
/// It keeps nothing it cannot rebuild from a log, so any other executor can
/// take a run up where this one left it.
///
/// ```
/// use corbits_core::testing::Scripted;
/// use corbits_core::{Agent, BuildError, Executor, Name, Stores};
///
/// fn executor(name: Name, stores: Stores) -> Result<Executor, BuildError> {
///     Executor::builder(name, stores)
///         .director(Agent::new("support"))
///         .inference(Scripted::new(["Hello!"]))
///         .build()
/// }
/// ```
pub struct Executor {
    options: ExecutorOptions,
    halt: CancellationToken,
    /// Held shared by each `run` in progress, so `stop` can wait them out.
    running: RwLock<()>,
    /// Kept beside the log and never in it.
    envelopes: kept::Envelopes,
    states: kept::States,
    /// Leases of its own it could not confirm released or renewed.
    leases: lease::Kept,
}

impl Executor {
    /// An executor with these options, checked for nothing: use
    /// [`builder`](Self::builder).
    #[doc(hidden)]
    pub fn new(mut options: ExecutorOptions) -> Self {
        // A store is told whole milliseconds: counting on more than those,
        // the executor would take itself for the holder of a lease that ran
        // out.
        let ttl = (options.lease_ttl).clamp(Duration::from_millis(1), LONGEST_LEASE);
        let part = Duration::from_nanos(u64::from(ttl.subsec_nanos() % 1_000_000));
        options.lease_ttl = ttl - part;
        Self {
            states: kept::States::new(options.kept_runs),
            options,
            halt: CancellationToken::new(),
            running: RwLock::new(()),
            envelopes: Arc::new(Mutex::new(kept::Recent::new(MOST_ENVELOPES))),
            leases: lease::Kept::default(),
        }
    }

    /// Takes one run as far as it can go now.
    ///
    /// The future may be dropped: the run's calls are halted, its lease is
    /// renewed no more, and the next `run` takes it up again. Until the
    /// lease runs out no other executor can.
    ///
    /// # Errors
    ///
    /// [`ExecutorError::Stopped`] when the executor was stopped before it
    /// held the run's lease; a run it held answers [`RunOutcome::Lost`]. Any
    /// other error leaves the run as its log says, for this or another
    /// executor to take up again.
    ///
    /// # Panics
    ///
    /// Outside a tokio runtime with its time driver enabled.
    pub async fn run(&self, run_id: &Id) -> Result<RunResult, ExecutorError> {
        // A `stop` that waits for its runs keeps new ones from the lock.
        let _running = tokio::select! {
            biased;
            () = self.halt.cancelled() => return Err(ExecutorError::Stopped),
            running = self.running.read() => running,
        };
        self.take(run_id).await
    }

    /// Halts every run in progress, and returns once each has returned, its
    /// calls aborted: within one lease time, however its store answers.
    /// Every `run` after it fails.
    pub async fn stop(&self) {
        self.halt.cancel();
        let _halted = self.running.write().await;
    }

    /// Drops what the executor holds of a run in memory: its state and the
    /// envelopes it sealed. A node that erased or deleted the run calls
    /// this, so no value of it stays here. A `run` of it under way goes on,
    /// and leaves no state behind.
    pub fn forget(&self, run_id: &Id) {
        self.states.forget(run_id);
        let mut envelopes = (self.envelopes.lock()).unwrap_or_else(PoisonError::into_inner);
        envelopes.retain(|sealed| sealed.run_id != *run_id);
    }

    fn mint(&self) -> Id {
        (self.options.ids)()
    }
}

impl fmt::Debug for ExecutorOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ExecutorOptions")
            .field("executor_id", &self.executor_id)
            .field("lease_ttl", &self.lease_ttl)
            .field("linger", &self.linger)
            .field("kept_runs", &self.kept_runs)
            .field("fail_unresolved", &self.fail_unresolved)
            .finish_non_exhaustive()
    }
}

impl fmt::Debug for Executor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Executor")
            .field("options", &self.options)
            .field("stopped", &self.halt.is_cancelled())
            .finish_non_exhaustive()
    }
}
