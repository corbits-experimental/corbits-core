//! An executor of a hub's runs: a process that claims them, over HTTP, and
//! executes several at once.

use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::future::Future;
use std::io::Write;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::{self, JoinError, JoinSet};
use tokio::time::{sleep, sleep_until, Instant};

use crate::director::Director;
use crate::event::{Event, Failure, Id, Name};
use crate::executor::{Executor, ExecutorBuilder, ExecutorError, RunOutcome, RunResult};
use crate::heard::{Heard, OnEvent};
use crate::in_words::shows;
use crate::ports::http::{ClaimRequest, DirectorId, HttpPorts, RemoteError};
use crate::ports::{
    AppendRequest, AppendResult, LogStore, PortCall, PortError, PortErrorKind, ReadRequest,
};
use crate::served::{serves, BuildError, Served};
use crate::serving::{Held, Serving};
use crate::standing::FailedAt;

impl DirectorId {
    /// How a claim names `director`.
    pub fn of(director: &dyn Director) -> Self {
        Self {
            reference: director.director_ref().into(),
            hash: director.hash().into(),
        }
    }
}

#[cfg(test)]
mod tests;

/// How long the hub may hold a claim it has no run for.
const CLAIM_WAIT_MS: u64 = 20_000;

/// The largest number a hub reads as the one that was written.
const MOST_ASKED: u64 = (1 << 53) - 1;

/// The least time between two claims that start nothing, the wait before a
/// run that did not get on is tried again, and the first wait after the hub
/// did not answer, doubled for each one after.
const BACKOFF: Duration = Duration::from_millis(250);
const LONGEST_BACKOFF: Duration = Duration::from_secs(5);

/// A run this worker's executor refused, such as one written by a newer
/// release. The worker leaves it to another for good.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[error("refused ({}): {}", .0.code().unwrap_or("refused"), .0.message)]
pub struct RunRefused(pub Failure);

/// A run this worker parked, since the code that decides it no longer does
/// what the run's log says. It names the gate the run waits at and says how the
/// run is freed. It is told once, by whoever parks it.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[error("{}", .0.message)]
pub struct RunParked(pub Failure);

type Hear = dyn Fn(Option<&Id>, &(dyn Error + 'static)) + Send + Sync;

/// What `on_event` did, for whoever hears of a worker's problems.
#[derive(Clone, Debug, thiserror::Error)]
#[error("on_event panicked: {0}")]
struct Panicked(String);

/// The log of the worker's executor, which tells whoever runs the worker of
/// what is written: as it is, so once, whoever goes on with the run.
struct ToldLog {
    log: Arc<dyn LogStore>,
    on_event: Option<Arc<OnEvent>>,
    hear: Arc<Hear>,
}

#[crate::async_trait]
impl LogStore for ToldLog {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let run_id = req.run_id.clone();
        let heard = Heard::of(&req, self.on_event.is_some());
        let appended = self.log.append(req).await?;
        if !matches!(appended, AppendResult::Ok { .. }) {
            return Ok(appended);
        }
        if let Some(why) = heard.tell(self.on_event.as_deref()) {
            (self.hear)(Some(&run_id), &Panicked(why));
        }
        if let Some(why) = heard.parked {
            (self.hear)(Some(&run_id), &RunParked(why));
        }
        if let Some(why) = heard.failed {
            // The step is known from what came before, which a hub that does
            // not answer keeps to itself.
            let log = self.log.read(ReadRequest::new(run_id.clone())).await;
            let failed = FailedAt::of(&log.unwrap_or_default(), &why);
            (self.hear)(Some(&run_id), &failed);
        }
        Ok(appended)
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

/// A [`Worker`] in the making: see [`Worker::builder`].
#[must_use]
pub struct WorkerBuilder {
    hub: Arc<HttpPorts>,
    served: Served,
    learns: bool,
    concurrency: usize,
    drain: Duration,
    hear: Arc<Hear>,
    on_event: Option<Arc<OnEvent>>,
}

shows!(WorkerBuilder {
    hub,
    concurrency,
    drain
});

serves!(WorkerBuilder);

impl WorkerBuilder {
    /// The most runs worked on at once: 8 unless given. One that waits for a
    /// person, a timer or a child counts for none.
    pub fn concurrency(mut self, runs: usize) -> Self {
        self.concurrency = runs;
        self
    }

    /// How long the runs in progress may go on once the worker stops: 30
    /// seconds unless given. Those that take longer are halted where they
    /// are and their leases given back, for another worker to go on with. A
    /// hub that does not answer holds that up for 30 seconds at most, the
    /// time a lease lasts.
    pub fn drain(mut self, wait: Duration) -> Self {
        self.drain = wait;
        self
    }

    /// Told each event this worker writes, after it is written: for a log or
    /// a live view, `{event}` being one line. Keep it short: the run waits for
    /// it. Where it panics, the run goes on, and
    /// [`on_problem`](Self::on_problem) hears of it.
    pub fn on_event(mut self, hear: impl Fn(&Event) + Send + Sync + 'static) -> Self {
        self.on_event = Some(Arc::new(hear));
        self
    }

    /// Hears what the worker carries on from, in place of a line on stderr
    /// for each: with no run, a hub that did not answer; with one, why it did
    /// not get on. The worker tries again each time, but after a
    /// [`RunRefused`], a [`RunParked`] and a [`FailedAt`](crate::FailedAt),
    /// by which a run failed, and at which step.
    ///
    /// It is called on the worker's own tasks, so it must not block.
    pub fn on_problem(
        mut self,
        hear: impl Fn(Option<&Id>, &(dyn Error + 'static)) + Send + Sync + 'static,
    ) -> Self {
        self.hear = Arc::new(hear);
        self
    }

    /// It may be built with no director yet: it is told of them while it
    /// runs, by [`Worker::serving`]. Without this, [`build`](Self::build)
    /// takes that for a mistake.
    pub fn learns(mut self) -> Self {
        self.learns = true;
        self
    }

    /// The worker. The hub is not asked anything yet: see
    /// [`Worker::run_until`].
    ///
    /// # Errors
    ///
    /// When a run it takes could not be served, or the
    /// [`concurrency`](Self::concurrency) is 0: see [`BuildError`].
    #[expect(clippy::missing_panics_doc, reason = "the name is one")]
    pub fn build(self) -> Result<Worker, BuildError> {
        if self.served.current.is_empty() && !self.learns {
            return Err(BuildError::NoDirector);
        }
        if self.concurrency == 0 {
            return Err(BuildError::NoConcurrency);
        }
        let directors = Held::of(&self.served)?;
        // The hub says its real name once it is asked.
        let name = Name::new("worker").expect("a name");
        let mut executor = Executor::builder(name, self.hub.clone());
        executor.served = self.served;
        Ok(Worker {
            hub: self.hub,
            executor,
            serves: Serves {
                directors: Arc::new(directors),
                learned: watch::Sender::default(),
            },
            concurrency: self.concurrency,
            drain: self.drain,
            hear: self.hear,
            on_event: self.on_event,
        })
    }
}

/// Claims runs from a hub over HTTP and executes them.
///
/// ```no_run
/// use corbits_core::ports::http::HttpPorts;
/// use corbits_core::testing::Scripted;
/// use corbits_core::{Agent, Worker};
///
/// # #[tokio::main]
/// # async fn main() -> Result<(), Box<dyn std::error::Error>> {
/// # let model = Scripted::new(["Hello!"]);
/// let token = std::env::var("HUB_TOKEN")?;
/// let hub = HttpPorts::builder("https://hub.example.com", token).build()?;
/// let worker = Worker::builder(hub)
///     .director(Agent::new("support").conversation())
///     .inference(model)
///     .build()?;
/// worker.run_until(tokio::signal::ctrl_c()).await?;
/// # Ok(()) }
/// ```
#[must_use = "a worker works once it runs"]
pub struct Worker {
    hub: Arc<HttpPorts>,
    executor: ExecutorBuilder,
    serves: Serves,
    concurrency: usize,
    drain: Duration,
    hear: Arc<Hear>,
    on_event: Option<Arc<OnEvent>>,
}

impl fmt::Debug for Worker {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let named = |held: &[DirectorId]| -> Vec<String> {
            let name = |d: &DirectorId| format!("{}@{}", d.reference, d.hash);
            held.iter().map(name).collect()
        };
        let claim = self.serves.claim(0);
        f.debug_struct("Worker")
            .field("hub", &self.hub)
            .field("directors", &named(&claim.directors))
            .field("previous", &named(&claim.previous))
            .field("concurrency", &self.concurrency)
            .field("drain", &self.drain)
            .finish_non_exhaustive()
    }
}

impl Worker {
    /// A worker of `hub`, by the name the hub knows its token by, which is
    /// what [`Standing::holder`](crate::Standing::holder) says. It claims
    /// the runs of the directors it is given and of all they may spawn, so
    /// the hub must let its token serve each, and spawn the latter. It allows
    /// every tool until it is given an [`access`](WorkerBuilder::access)
    /// port.
    ///
    /// What it meets once it runs:
    ///
    /// - **The hub refuses its token**, at the start or later:
    ///   [`run_until`](Self::run_until) drains and returns the refusal, since
    ///   no retry fixes it.
    /// - **The hub cannot be reached**, at the start or later: it tries again
    ///   until the hub answers, after 250 ms at first and 5 seconds at most.
    ///   [`on_problem`](WorkerBuilder::on_problem) hears each failure.
    /// - **It is stopped while the hub holds its claim**, which takes up to 20
    ///   seconds when there is no work: the claim is dropped, and an idle
    ///   worker returns at once.
    pub fn builder(hub: HttpPorts) -> WorkerBuilder {
        WorkerBuilder {
            hub: Arc::new(hub),
            served: Served::allowing_all(),
            learns: false,
            concurrency: 8,
            drain: Duration::from_secs(30),
            hear: Arc::new(say),
            on_event: None,
        }
    }

    /// The directors it serves, to change once it runs: take this before
    /// [`run_until`](Self::run_until) takes the worker. What it is told goes
    /// into a claim at once, so a run of a workflow saved this moment does
    /// not wait for the claim the hub holds. The hub must let the worker's
    /// token serve its ref.
    ///
    /// ```no_run
    /// use corbits_core::document::Registry;
    /// use corbits_core::ports::http::HttpPorts;
    /// use corbits_core::{Worker, WorkflowDocument};
    ///
    /// # async fn work(hub: HttpPorts, registry: Registry, saved: &str) -> Result<(), Box<dyn std::error::Error>> {
    /// let worker = Worker::builder(hub).learns().build()?;
    /// let serving = worker.serving();
    /// let working = tokio::spawn(worker.run_until(tokio::signal::ctrl_c()));
    ///
    /// // Whenever a workflow is saved:
    /// let document: WorkflowDocument = saved.parse()?;
    /// serving.director(registry.load(&document)?)?;
    /// # working.await??;
    /// # Ok(()) }
    /// ```
    pub fn serving(&self) -> Serving {
        let learned = self.serves.learned.clone();
        Serving::new(
            self.serves.directors.clone(),
            |_| (),
            move || {
                learned.send_replace(());
            },
        )
    }

    /// Works until `stop` resolves, whatever to. It then claims no more, and
    /// returns once its runs came to rest or were halted: see
    /// [`drain`](WorkerBuilder::drain).
    ///
    /// Nothing cuts that short but dropping the future, which halts the runs
    /// without giving their leases back: no other worker takes them up before
    /// those run out. A second ctrl-c does not, since tokio took over the
    /// first one's signal.
    ///
    /// # Errors
    ///
    /// When the hub refuses this worker, by an error of kind
    /// [`PortErrorKind::Refused`] that says which hub, and why. The runs in
    /// progress are drained first.
    ///
    /// # Panics
    ///
    /// Outside a tokio runtime with its time and I/O drivers enabled.
    pub async fn run_until(self, stop: impl Future) -> Result<(), PortError> {
        let mut stop = pin!(stop);
        let name = tokio::select! {
            biased;
            _ = &mut stop => return Ok(()),
            name = self.name() => name?,
        };
        let hear = self.hear.clone();
        let executor = self.executor.named(name).logged_by(|log| {
            Arc::new(ToldLog {
                log,
                on_event: self.on_event,
                hear,
            })
        });
        let executor = executor.over(self.serves.directors.clone());
        let executor = executor.expect("a hub has no clock to differ from");
        let mut runs = Runs {
            executor: Arc::new(executor),
            most: self.concurrency,
            tasks: JoinSet::new(),
            active: HashMap::new(),
            cooling: HashMap::new(),
            hear: self.hear,
        };
        let ended = tokio::select! {
            biased;
            _ = &mut stop => Ok(()),
            refusal = runs.work(&self.hub, &self.serves) => Err(refusal),
        };
        runs.drain(self.drain).await;
        ended
    }

    /// The executor its token is of, asked until the hub answers.
    async fn name(&self) -> Result<Name, PortError> {
        let mut backoff = BACKOFF;
        loop {
            match self.hub.identity().await {
                Ok(identity) => return Ok(identity.executor_id),
                Err(why) if why.kind() == PortErrorKind::Refused => {
                    return Err(refused_by(&self.hub, why))
                }
                Err(why) => (self.hear)(None, &why),
            }
            sleep(backoff).await;
            backoff = (backoff * 2).min(LONGEST_BACKOFF);
        }
    }
}

/// The directors a worker claims runs of.
struct Serves {
    directors: Arc<Held>,
    /// They are others than the last claim named.
    learned: watch::Sender<()>,
}

impl Serves {
    /// A claim of runs of those it holds now, and of those they may spawn: a
    /// child is a run of its own, and its parent waits until some worker takes
    /// it.
    fn claim(&self, most: u64) -> ClaimRequest {
        let directors = self.directors.directors();
        let current = directors.current().map(|d| DirectorId::of(&**d));
        let previous = directors.previous().map(|d| DirectorId::of(&**d));
        ClaimRequest::new(most, current.collect())
            .previous(previous.collect())
            .wait_ms(CLAIM_WAIT_MS)
    }
}

type Ended = Result<(task::Id, Result<RunResult, ExecutorError>), JoinError>;

/// The runs a worker has in progress, and those it leaves alone.
struct Runs {
    executor: Arc<Executor>,
    /// The most in progress at once.
    most: usize,
    tasks: JoinSet<Result<RunResult, ExecutorError>>,
    /// Which run each task executes.
    active: HashMap<task::Id, Id>,
    /// The runs not to take before a time, or, without one, ever again.
    cooling: HashMap<Id, Option<Instant>>,
    hear: Arc<Hear>,
}

impl Runs {
    /// Claims runs and executes them until the hub refuses the worker, and
    /// says why it did.
    async fn work(&mut self, hub: &HttpPorts, serves: &Serves) -> PortError {
        let mut backoff = BACKOFF;
        let mut learned = serves.learned.subscribe();
        loop {
            let free = self.most - self.active.len();
            if free == 0 {
                if let Some(ended) = self.tasks.join_next_with_id().await {
                    self.ended(ended);
                }
                continue;
            }
            if learned.has_changed().unwrap_or_default() {
                // What it refused of one director it may not of another.
                self.cooling.retain(|_, until| until.is_some());
            }
            learned.borrow_and_update();
            let claim = serves.claim((free as u64).min(MOST_ASKED));
            let asked = Instant::now();
            let claimed = tokio::select! {
                biased;
                claimed = self.meanwhile(hub.claim(&claim)) => claimed,
                // The hub may hold the claim for long, and it is out of date.
                Ok(()) = learned.changed() => {
                    learned.mark_changed();
                    continue;
                }
            };
            let offered = match claimed {
                Ok(claimed) => claimed.run_ids,
                Err(why) if why.kind() == PortErrorKind::Refused => return refused_by(hub, why),
                Err(why) => {
                    (self.hear)(None, &why);
                    self.meanwhile(sleep(backoff)).await;
                    backoff = (backoff * 2).min(LONGEST_BACKOFF);
                    continue;
                }
            };
            backoff = BACKOFF;
            let mut fresh = self.fresh(offered);
            fresh.truncate(free);
            if fresh.is_empty() {
                // A claim the hub held has waited already. One of only runs
                // left alone was answered at once, and the next would be too.
                self.meanwhile(sleep_until(asked + BACKOFF)).await;
            }
            for run_id in fresh {
                self.start(run_id);
            }
        }
    }

    /// Lets the runs in progress come to rest within `wait`, then halts the
    /// others and gives their leases back.
    async fn drain(mut self, wait: Duration) {
        if tokio::time::timeout(wait, self.rest()).await.is_err() {
            self.executor.stop().await;
            self.rest().await;
        }
    }

    async fn rest(&mut self) {
        while let Some(ended) = self.tasks.join_next_with_id().await {
            self.ended(ended);
        }
    }

    /// Waits for `work`, taking note of the runs that end while it lasts.
    async fn meanwhile<T>(&mut self, work: impl Future<Output = T>) -> T {
        let mut work = pin!(work);
        loop {
            tokio::select! {
                biased;
                Some(ended) = self.tasks.join_next_with_id() => self.ended(ended),
                done = &mut work => return done,
            }
        }
    }

    /// Those of `offered` to take now.
    fn fresh(&mut self, offered: Vec<Id>) -> Vec<Id> {
        let now = Instant::now();
        self.cooling
            .retain(|_, until| until.is_none_or(|until| until > now));
        let mut fresh = Vec::new();
        for run_id in offered {
            let active = self.active.values().any(|active| *active == run_id);
            if !active && !self.cooling.contains_key(&run_id) && !fresh.contains(&run_id) {
                fresh.push(run_id);
            }
        }
        fresh
    }

    fn start(&mut self, run_id: Id) {
        let (executor, taken) = (self.executor.clone(), run_id.clone());
        let task = self.tasks.spawn(async move { executor.run(&taken).await });
        self.active.insert(task.id(), run_id);
    }

    /// Takes note of how a run ended. One that did not get on is offered
    /// again at once, so it is left alone for a moment; one this executor
    /// refuses it refuses each time, so it is left to another worker for good.
    fn ended(&mut self, ended: Ended) {
        let (task, result) = match ended {
            Ok((task, result)) => (task, Ok(result)),
            Err(panicked) => (panicked.id(), Err(panicked)),
        };
        let Some(run_id) = self.active.remove(&task) else {
            return;
        };
        let tell = |why: &(dyn Error + 'static)| (self.hear)(Some(&run_id), why);
        let mut until = Some(Instant::now() + BACKOFF);
        match result {
            Ok(Ok(RunResult { status, .. })) => match status {
                RunOutcome::Done(_) | RunOutcome::Idle => return,
                RunOutcome::Busy | RunOutcome::Lost => {}
                RunOutcome::Unresolved { director } => {
                    let why = format!("this worker holds no director {director}");
                    tell(&PortError::new(why));
                }
                RunOutcome::Refused(why) => {
                    tell(&RunRefused(why));
                    until = None;
                }
            },
            // Halted by the worker's own stop, which says nothing of the run.
            Ok(Err(ExecutorError::Stopped)) => {}
            Ok(Err(why)) => tell(&why),
            Err(panicked) => tell(&panicked),
        }
        self.cooling.insert(run_id, until);
    }
}

/// The hub's refusal of a worker, for who runs it: which hub, and what to
/// fix.
fn refused_by(hub: &HttpPorts, why: PortError) -> PortError {
    let remote = why.source().and_then(|why| why.downcast_ref());
    let Some(RemoteError { status, problem }) = remote.cloned() else {
        return why;
    };
    let whom = match status {
        401 => "this worker's token",
        _ => "this worker",
    };
    let said = match &problem {
        Some(problem) => problem.detail.as_ref().unwrap_or(&problem.error),
        None => "not a hub's answer, so check the endpoint",
    };
    let endpoint = hub.endpoint();
    let message = format!("the hub at {endpoint} refused {whom} ({status}): {said}");
    PortError::of(PortErrorKind::Refused, message).with_source(RemoteError { status, problem })
}

/// What a worker does with a problem unless it is given something else.
fn say(run_id: Option<&Id>, why: &(dyn Error + 'static)) {
    let why = Failure::caused_by("", why).message;
    let said = match run_id {
        Some(run_id) => format!("worker: run {run_id}: {why}\n"),
        None => format!("worker: {why}\n"),
    };
    // `eprintln` panics once nobody reads stderr, which would end the worker.
    let _ = std::io::stderr().write_all(said.as_bytes());
}
