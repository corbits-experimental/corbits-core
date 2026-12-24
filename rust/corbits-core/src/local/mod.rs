//! Runs in this process: a node, an executor and what drives them.

mod door;
mod drive;
mod error;
mod held;
mod run;
mod sent;
#[cfg(test)]
mod tests;
mod watch;

use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;

pub use error::RuntimeError;
pub use run::{Follow, GateAt, Run, Start};

use crate::blobs::spilling::SpillingLog;
use crate::blobs::store::BlobStore;
use crate::director::Director;
use crate::event::port::{AccessDecision, AccessOutput, AccessRequest};
use crate::event::shapes::GrantRef;
use crate::event::{Event, Failure, Id, Name};
use crate::executor::{Executor, ExecutorOptions};
use crate::heard::OnEvent;
use crate::node::drive::random_id;
use crate::node::erasure::WithErasure;
use crate::node::Node;
use crate::ports::driven::{Access, PortContext};
use crate::ports::stores::Stores;
use crate::ports::{ListRunsRequest, NodeLog};
use crate::report::RunReport;
use crate::runs::Runs;
use crate::served::{serves, BuildError, Served};
use crate::serving::Serving;
use crate::workflow::Misfit;
use door::{ExecutorsLog, NodesLog};
use drive::{Inner, Parts};
use held::Held;

/// What is told of a run's problem.
type Hear = Box<dyn Fn(Option<&Id>, &RuntimeError) + Send + Sync>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A policy that allows everything: a runtime in one process asks nobody
/// unless it is given another.
pub(crate) struct AllowAll;

#[async_trait::async_trait]
impl Access for AllowAll {
    async fn decide(&self, _: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        // Named in the log, so a reader can tell that nobody was asked.
        let grant = GrantRef {
            grant_id: "allow-all".into(),
        };
        Ok(AccessOutput {
            matched: Some(vec![grant]),
            ..AccessOutput::new(AccessDecision::Allow)
        })
    }
}

/// What a [`LocalRuntime`] is made with.
#[must_use]
pub struct LocalRuntimeBuilder {
    served: Served,
    stores: Option<Stores>,
    name: Option<String>,
    concurrency: Option<usize>,
    drain: Duration,
    hear: Option<Hear>,
    on_event: Option<Arc<OnEvent>>,
}

impl fmt::Debug for LocalRuntimeBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LocalRuntimeBuilder")
            .finish_non_exhaustive()
    }
}

serves!(LocalRuntimeBuilder);

/// A name no other runtime on the same stores has.
fn named(what: &str) -> Name {
    Name::new(format!("{what}-{}", random_id())).expect("a name")
}

impl LocalRuntimeBuilder {
    /// Where the runs are kept: in memory unless given. Runtimes of other
    /// processes may have the same ones, and go on with each other's runs.
    ///
    /// A call that fails is made again. One that never returns is waited for
    /// without end, so a store that asks a network gives up by itself.
    pub fn stores(mut self, stores: Stores) -> Self {
        self.stores = Some(stores);
        self
    }

    /// What this process is called: in its leases, and so in
    /// [`Standing::holder`](crate::Standing::holder). Made up unless given.
    /// No two that run at once on the same stores may have one name: each
    /// would take the other's runs for its own.
    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    /// The most runs worked on at once: all unless given. One that waits for
    /// a person, a timer or a child counts for none. One that waits for its
    /// turn is not held, so another process may take it.
    pub fn concurrency(mut self, runs: usize) -> Self {
        self.concurrency = Some(runs);
        self
    }

    /// How long a [`shutdown`](LocalRuntime::shutdown) lets the runs under
    /// way go on until each waits: not at all unless given. Those that take
    /// longer are stopped where they are, for another process to go on with.
    pub fn drain(mut self, wait: Duration) -> Self {
        self.drain = wait;
        self
    }

    /// Told each event this process writes, after it is written: for a log
    /// or a live view, `{event}` being one line. Keep it short: the run waits
    /// for it. Of a run that another process goes on with, that one tells;
    /// [`Run::follow`] gives all of a run's, whoever writes them.
    ///
    /// Where it panics, the run goes on, and
    /// [`on_problem`](Self::on_problem) hears [`RuntimeError::Panicked`].
    pub fn on_event(mut self, hear: impl Fn(&Event) + Send + Sync + 'static) -> Self {
        self.on_event = Some(Arc::new(hear));
        self
    }

    /// What is told when a run failed, cannot go on, or did not take an
    /// input:
    ///
    /// - [`RuntimeError::FailedAt`]: the run failed, at which step and why.
    ///   Told once, by the process that writes it, of a child too, whose
    ///   parent may go on without it.
    /// - [`RuntimeError::Unresolved`]: no director held decides the run.
    /// - [`RuntimeError::Refused`]: the run refused an input after it was
    ///   sent, or cannot be driven as it is. With the code
    ///   [`workflow::CHANGED`](crate::workflow::CHANGED) or
    ///   [`document::CHANGED`](crate::document::CHANGED) its workflow changed
    ///   under it and does not fit its log, and it is parked: told once, by the
    ///   process that parks it, in words that say how to free it.
    /// - [`RuntimeError::Store`]: a store failed several times in a row. The
    ///   runtime goes on trying, and tells once. Without a run id, it failed
    ///   as the runtime looked for work.
    ///
    /// Nobody may be waiting for the run, so this is where to log it. It is
    /// called from the task that drives the run and must not block.
    pub fn on_problem(
        mut self,
        hear: impl Fn(Option<&Id>, &RuntimeError) + Send + Sync + 'static,
    ) -> Self {
        self.hear = Some(Box::new(hear));
        self
    }

    /// The runtime, driving its runs from now on: those of its stores that
    /// an earlier process left unfinished too, with no need to
    /// [`open`](LocalRuntime::open) them. A run whose director it was not
    /// given is left as it is, and told to [`on_problem`](Self::on_problem).
    ///
    /// Its runs go on in the tokio runtime this is called in. Built outside
    /// of one, it begins in the one it is first used in.
    ///
    /// # Errors
    ///
    /// When the directors given cannot be held together, nothing serves a
    /// module op or the model that one of them may call, the stores go by
    /// another [`clock`](Self::clock), the [`name`](Self::name) is none, or
    /// the [`concurrency`](Self::concurrency) is 0.
    pub fn build(self) -> Result<LocalRuntime, BuildError> {
        self.made(false)
    }

    fn made(self, is_front: bool) -> Result<LocalRuntime, BuildError> {
        if self.concurrency == Some(0) {
            return Err(BuildError::NoConcurrency);
        }
        let clock = self
            .stores
            .as_ref()
            .and_then(|stores| stores.clock.as_ref());
        let clock = self.served.clock(clock)?;
        let shared = self.stores.is_some();
        let stores = self.stores.unwrap_or_else(|| Stores::in_memory_at(&clock));
        let held = Arc::new(Held::of(&self.served)?);
        let name = match self.name {
            Some(name) => Name::new(name).map_err(|why| BuildError::Name(why.to_string()))?,
            None => named("local"),
        };
        let inner = Arc::new_cyclic(|inner| {
            let Stores {
                log,
                lease,
                inbox,
                blobs,
                ..
            } = stores.clone();
            let door = ExecutorsLog {
                log: SpillingLog::new(log.clone(), blobs.clone()),
                inner: inner.clone(),
            };
            let mut options =
                ExecutorOptions::new(name.clone(), Arc::new(door), lease.clone(), inbox.clone());
            self.served.give(&mut options, held.clone(), clock.clone());
            options.blobs = blobs.clone().map(|blobs| {
                let blobs: Arc<dyn BlobStore> = Arc::new(WithErasure::new(blobs, log.clone()));
                blobs
            });
            let log: Arc<dyn NodeLog> = Arc::new(NodesLog {
                log,
                inner: inner.clone(),
            });
            let node = Node::new(named("local-node"), log, lease, inbox, blobs);
            Inner::new(Parts {
                name,
                node: node.with_clock(clock.clone()),
                clock,
                executor: Executor::new(options),
                held,
                stores,
                shared,
                is_front,
                concurrency: self.concurrency,
                drain: self.drain,
                hear: self.hear,
                on_event: self.on_event,
            })
        });
        inner.begin();
        Ok(LocalRuntime {
            _owner: Arc::new(Owner(inner.clone())),
            inner,
        })
    }
}

/// Held by every handle: the last one dropped stops what goes on.
struct Owner(Arc<Inner>);

impl Drop for Owner {
    fn drop(&mut self) {
        self.0.abandon();
    }
}

/// Runs agents and other directors in this process. It holds the stores,
/// drives every run in the background, fires timers and runs children, until
/// its last clone and [`Run`] are dropped. A process that ends calls
/// [`shutdown`](Self::shutdown) first, so that another can go on with its
/// runs at once.
///
/// ```
/// use corbits_core::testing::{say, Scripted};
/// use corbits_core::{Agent, LocalRuntime};
///
/// # #[tokio::main(flavor = "current_thread")]
/// # async fn main() -> Result<(), corbits_core::RuntimeError> {
/// let agent = Agent::new("hello").system_prompt("Be brief.");
/// let runtime = LocalRuntime::builder()
///     .inference(Scripted::new([say("Hello!")]))
///     .build()?;
/// let report = runtime.run(&agent, "Hi").await?;
/// assert_eq!(report.reply.as_deref(), Some("Hello!"));
/// # Ok(()) }
/// ```
#[derive(Clone)]
pub struct LocalRuntime {
    inner: Arc<Inner>,
    _owner: Arc<Owner>,
}

impl fmt::Debug for LocalRuntime {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LocalRuntime").finish_non_exhaustive()
    }
}

impl LocalRuntime {
    /// A runtime with stores in memory, no model and every tool allowed,
    /// until told otherwise.
    ///
    /// # Panics
    ///
    /// Never.
    pub fn builder() -> LocalRuntimeBuilder {
        let mut served = Served::default();
        served.ports = served.ports.access(AllowAll);
        LocalRuntimeBuilder {
            served,
            stores: None,
            name: None,
            concurrency: None,
            drain: Duration::ZERO,
            hear: None,
            on_event: None,
        }
    }

    /// One that works on no run of these stores: what [`Runs::over`] is.
    pub(crate) fn front(stores: Stores) -> Self {
        let front = Self::builder().stores(stores).made(true);
        front.expect("nothing was given that could be refused")
    }

    /// Starts a run and waits until it is settled: it ended, or waits for a
    /// person. `run(d, input)` is `start(d, input).await?.settled()`.
    ///
    /// # Errors
    ///
    /// As [`start`](Self::start) and [`Run::settled`] do.
    pub async fn run<D: Director + Clone + 'static>(
        &self,
        director: &D,
        input: impl Serialize,
    ) -> Result<RunReport, RuntimeError> {
        self.start(director, input).await?.settled().await
    }

    /// Starts a run, which goes on in the background. Await it for the
    /// [`Run`], once anything else is set:
    /// `runtime.start(&agent, "Hi").run_id("chat-7").await?`.
    ///
    /// The run is decided, and its tools are run, by this very value for as
    /// long as this runtime lives, unless you [`forget`](Serving::forget) or
    /// [`replace`](Serving::replace) it. After a restart it is by whatever holds
    /// the director's ref and hash then, and so is a child it starts. What
    /// differs from one run to the next, such as the customer, therefore
    /// belongs in the input or the principal and not in a tool's closure.
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Build`] when nothing serves a module op that the
    /// director may call, `run-exists` for a `run_id` that is taken, and
    /// `run-busy` while another start of the same id goes on.
    pub fn start<D: Director + Clone + 'static>(
        &self,
        director: &D,
        input: impl Serialize,
    ) -> Start {
        Start::new(self.clone(), Arc::new(director.clone()), &input)
    }

    pub(crate) fn start_by_name<I: Serialize + ?Sized>(&self, director: &str, input: &I) -> Start {
        Start::named(self.clone(), director, input)
    }

    /// Every run of this runtime's stores, whoever started it: to list those
    /// that have not ended, or to start one of a director by its name.
    pub fn runs(&self) -> Runs {
        Runs::of(self.clone())
    }

    pub(crate) async fn live(&self) -> Result<Vec<Run>, RuntimeError> {
        let inner = self.ready()?;
        // The newest first: a run that changes meanwhile is not met again.
        let mut asked = ListRunsRequest {
            live: true,
            newest: true,
            ..ListRunsRequest::default()
        };
        let mut runs = Vec::new();
        loop {
            let page = inner.stores.log.list_runs(asked.clone()).await?;
            if page.run_ids.is_empty() {
                return Ok(runs);
            }
            let listed = page.run_ids.into_iter();
            runs.extend(listed.map(|run_id| Run::new(self.clone(), run_id)));
            if page.cursor.is_none() {
                return Ok(runs);
            }
            asked.cursor = page.cursor;
        }
    }

    /// The live runs that what is held here could not go on with, and why.
    /// After a deploy: those that are parked, or will be at their next cause.
    /// [`Runs::misfits`] says it of a version before that.
    ///
    /// A parked run whose earlier version is held here is not among them: it goes
    /// back to that at its next cause, or at once when you
    /// [`resume`](Run::resume) it. Nor is one whose director is held here under
    /// no version, which another service may hold:
    /// [`on_problem`](LocalRuntimeBuilder::on_problem) tells of those.
    ///
    /// # Errors
    ///
    /// When a store does not answer.
    pub async fn misfits(&self) -> Result<Vec<(Run, Misfit)>, RuntimeError> {
        let mut found = Vec::new();
        for run in self.live().await? {
            let misfit = run.misfit_here().await?;
            found.extend(misfit.map(|why| (run, why)));
        }
        Ok(found)
    }

    /// A run by its id, whichever process started it.
    ///
    /// # Errors
    ///
    /// `no-such-run` when no log has that id.
    pub async fn open(&self, run_id: &str) -> Result<Run, RuntimeError> {
        let inner = self.ready()?;
        let run_id = Id::new(run_id).map_err(|why| RuntimeError::invalid(&why))?;
        let state = inner.node.state(&run_id, &inner.stop).await?;
        if state.status.run_id.is_none() {
            return Err(RuntimeError::no_such_run(&run_id));
        }
        inner.opened(&run_id, &state);
        Ok(Run::new(self.clone(), run_id))
    }

    /// The directors it serves, to change while it runs. [`start`](Self::start)
    /// serves the director it is given as [`Serving::director`] does. This is
    /// for one that no run is started of here, such as that of a run another
    /// process left, and to [forget](Serving::forget) one.
    pub fn serving(&self) -> Serving {
        let held = Arc::downgrade(&self.inner.held);
        let lets_go = move |gone: &dyn Fn(&dyn Director) -> bool| {
            if let Some(held) = held.upgrade() {
                held.unpin(gone);
            }
        };
        let inner = Arc::downgrade(&self.inner);
        let learned = move || {
            if let Some(inner) = inner.upgrade() {
                inner.retry_unresolved();
            }
        };
        Serving::new(self.inner.held.directors.clone(), lets_go, learned)
    }

    /// The node behind it, for what a runtime does not do: forks, erasure
    /// and deletion.
    pub fn node(&self) -> &Node {
        &self.inner.node
    }

    /// Stops every run where it is, for another process to go on with, and
    /// returns once each has let go of its lease. Those under way go on first
    /// for as long as [`drain`](LocalRuntimeBuilder::drain) says. A tool that is
    /// running is told to stop by its context's `signal`, and not waited for.
    /// With a store that hangs it takes as long as a lease lasts: 30 seconds.
    pub async fn shutdown(&self) {
        self.inner.shut_down().await;
    }

    /// What drives the runs, driving them by now.
    fn ready(&self) -> Result<&Arc<Inner>, RuntimeError> {
        self.inner.begin();
        if self.inner.closing.is_cancelled() {
            return Err(RuntimeError::Stopped);
        }
        Ok(&self.inner)
    }
}
