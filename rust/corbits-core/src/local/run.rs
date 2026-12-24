//! A run as its caller holds it.

use std::collections::{HashSet, VecDeque};
use std::fmt;
use std::future::{Future, IntoFuture};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::broadcast::Receiver;
use tokio::time::Instant;

use super::drive::{Backoff, Because, Inner, TOLD_AFTER};
use super::sent::{Outbox, Sent};
use super::{LocalRuntime, RuntimeError};
use crate::director::Director;
use crate::event::input::CancelOrigin;
use crate::event::shapes::{GateAnswer, InboundMessage, MediaSource, Trigger};
use crate::event::text::{NonEmpty, Principal};
use crate::event::{Decision, Event, Failure, Id, InputId, Name, Payload};
use crate::gates::{asks, listed, meant, was_opened};
use crate::modules::{reduce_with, InputName, Module};
use crate::names::{read_text, written};
use crate::node::drive::{random_id, Removal};
use crate::node::start::StartRequest;
use crate::parked;
use crate::readers::{children_to_look_up, spawn_order, OpenGate};
use crate::report::{is_settled, run_report_in_words, RunReport, WaitingOn};
use crate::standing::{Hands, Standing};
use crate::state::{ChildView, GateView, RunState, RunStatus};
use crate::workflow::{Misfit, Stop, STOP};

/// A run about to start: `.await` it.
#[must_use = "a run starts when it is awaited"]
pub struct Start {
    runtime: LocalRuntime,
    /// Of a run started by a director's name, none.
    director: Option<Arc<dyn Director>>,
    request: Result<StartRequest, RuntimeError>,
}

impl fmt::Debug for Start {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Start")
            .field("request", &self.request)
            .finish_non_exhaustive()
    }
}

impl Start {
    pub(super) fn new(
        runtime: LocalRuntime,
        director: Arc<dyn Director>,
        input: &impl Serialize,
    ) -> Self {
        let start = Self::named(runtime, director.director_ref(), input);
        // This one, whatever other version is held by the time it is first
        // driven.
        let hash = NonEmpty::new(director.hash()).ok();
        let start = start.with(|request| {
            request.director_hash = hash;
            Ok(())
        });
        Self {
            director: Some(director),
            ..start
        }
    }

    pub(super) fn named<I: Serialize + ?Sized>(
        runtime: LocalRuntime,
        director: &str,
        input: &I,
    ) -> Self {
        let request = || {
            let payload = written("the run's input", input)?;
            let name = Name::new(director).map_err(|why| RuntimeError::invalid(&why))?;
            let kind = NonEmpty::new("manual").expect("not empty");
            Ok(StartRequest::new(name, Trigger { kind, payload }))
        };
        Self {
            request: request(),
            runtime,
            director: None,
        }
    }

    fn with(mut self, set: impl FnOnce(&mut StartRequest) -> Result<(), RuntimeError>) -> Self {
        self.request = self.request.and_then(|mut request| {
            set(&mut request)?;
            Ok(request)
        });
        self
    }

    /// The run's id, one made for it otherwise. A second start of an id is
    /// refused as `run-exists`.
    pub fn run_id(self, run_id: impl Into<String>) -> Self {
        let run_id = Id::new(run_id);
        self.with(|request| {
            request.run_id = Some(run_id.map_err(|why| RuntimeError::invalid(&why))?);
            Ok(())
        })
    }

    /// Whom the run is for, as the caller authenticated them.
    pub fn principal(self, principal: Principal) -> Self {
        self.with(|request| {
            request.principal = Some(principal);
            Ok(())
        })
    }

    /// A label to find the run by.
    pub fn label(self, name: impl Into<String>, value: impl Into<String>) -> Self {
        let (name, value) = (name.into(), value.into());
        self.with(|request| {
            request.labels.get_or_insert_default().insert(name, value);
            Ok(())
        })
    }
}

impl IntoFuture for Start {
    type Output = Result<Run, RuntimeError>;
    type IntoFuture = Pin<Box<dyn Future<Output = Self::Output> + Send>>;

    fn into_future(self) -> Self::IntoFuture {
        Box::pin(async move {
            let Self {
                runtime,
                director,
                request,
            } = self;
            let mut request = request?;
            let inner = runtime.ready()?;
            if let Some(director) = &director {
                if inner.held.directors.hold(director)? {
                    inner.retry_unresolved();
                }
            }
            // Known before the run is, which may be driven at once.
            let run_id = request.run_id.get_or_insert_with(random_id).clone();
            if let Some(director) = &director {
                inner.held.starts(&run_id, director);
            }
            if let Err(why) = inner.node.start(request, &inner.stop).await {
                let why = RuntimeError::from(why);
                // A store that failed may have the run in its log all the same.
                if let (Some(director), false) = (&director, matches!(why, RuntimeError::Store(_)))
                {
                    inner.held.did_not_start(&run_id, director);
                }
                return Err(why);
            }
            if let Some(director) = director {
                inner.held.began(&run_id, director);
            }
            inner.go_on(&run_id, Because::Input);
            Ok(Run::new(runtime, run_id))
        })
    }
}

/// The gate [`Run::answer`] answers: one that [`Run::gate`] or a
/// [`RunReport`] gave, a child's included, or one of the run itself by its id.
/// Never named: `"manager".into()`.
#[derive(Clone, Copy, Debug)]
pub struct GateAt<'a> {
    run_id: Option<&'a Id>,
    gate_id: &'a str,
}

impl<'a> From<&'a str> for GateAt<'a> {
    fn from(gate_id: &'a str) -> Self {
        let run_id = None;
        Self { run_id, gate_id }
    }
}

impl<'a> From<&'a OpenGate> for GateAt<'a> {
    fn from(gate: &'a OpenGate) -> Self {
        Self {
            run_id: Some(&gate.run_id),
            gate_id: &gate.gate_id,
        }
    }
}

/// A run, to wait for, answer, follow and end: what starting or opening one
/// gives. It goes on whether or not this is held.
#[derive(Clone)]
#[allow(clippy::struct_field_names, reason = "an id alone could be its own")]
pub struct Run {
    runtime: LocalRuntime,
    run_id: Id,
    /// What was sent through it and its clones.
    outbox: Arc<Outbox>,
}

impl fmt::Debug for Run {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("Run").field(&self.run_id.as_str()).finish()
    }
}

/// What a waiting caller saw of a run and of those it started.
struct Seen {
    report: RunReport,
    /// That of the run first.
    states: Vec<RunState>,
    tree: HashSet<Id>,
    /// The heads of their logs, all together.
    heads: u64,
    /// Some of them are driven here, so when they come to rest is heard of.
    is_driven: bool,
    /// One of them that has work and is in no worker's hands, and its
    /// director: looked for by a caller who drives no run.
    unheld: Option<Unheld>,
}

/// A run with work that nobody has in hand.
struct Unheld {
    run_id: Id,
    director: String,
    /// No worker has ever had it.
    is_new: bool,
}

/// How often a run that another process may drive is looked at, at first.
const POLL: Duration = Duration::from_millis(50);
const SLOWEST_POLL: Duration = Duration::from_secs(5);
/// How long a caller who drives no run waits for a worker to take what waits
/// for one: as long as a lease lasts, after which another takes up what one
/// left.
const UNHELD: Duration = Duration::from_secs(30);
/// How many events are read ahead of whoever follows a run.
const READ_AHEAD: u64 = 500;

/// Returns once a run of `tree` may stand otherwise.
async fn moved(moves: &mut Receiver<Id>, tree: &HashSet<Id>) {
    // One that fell behind cannot know, and looks.
    while moves
        .recv()
        .await
        .is_ok_and(|run_id| !tree.contains(&run_id))
    {}
}

/// Whether trying again is worth while: a store may fail for a moment.
#[derive(Debug)]
struct Patience {
    backoff: Backoff,
    failures: u32,
}

impl Patience {
    fn new() -> Self {
        Self {
            backoff: Backoff::new(),
            failures: 0,
        }
    }

    /// Waits before another try, or gives up with `why`.
    async fn after(&mut self, inner: &Inner, why: RuntimeError) -> Result<(), RuntimeError> {
        if !matches!(why, RuntimeError::Store(_)) || self.failures + 1 >= TOLD_AFTER {
            return Err(why);
        }
        self.failures += 1;
        inner.rest(self.backoff.next()).await;
        Ok(())
    }
}

/// A caller who waits for a run, and looks at it each time it may stand
/// otherwise.
struct Watcher<'a> {
    run: &'a Run,
    /// What was seen last, and whoever tells of a move since.
    last: Option<(Seen, Receiver<Id>)>,
    patience: Patience,
    /// What it waits for may come of another process while a run of the tree
    /// is driven here: one that holds a run for the moment, or a child of it.
    looks_again: bool,
    poll: Duration,
    heads: u64,
    /// Since when a run has had work, and no worker went on with any of them.
    unheld: Option<Instant>,
}

impl<'a> Watcher<'a> {
    fn new(run: &'a Run) -> Self {
        Self {
            run,
            last: None,
            patience: Patience::new(),
            looks_again: false,
            poll: POLL,
            heads: 0,
            unheld: None,
        }
    }

    /// Looks at the run, but at once only the first time.
    async fn look(&mut self) -> Result<&Seen, RuntimeError> {
        if let Some((seen, moves)) = self.last.take() {
            self.wait(&seen, moves).await?;
        }
        loop {
            let inner = self.run.runtime.ready()?;
            // Subscribed before looked, so no move falls between the two.
            let moves = inner.moves();
            let seen = async {
                let seen = self.run.look(inner).await?;
                for run_id in self.run.outbox.unheard() {
                    inner.mailbox.collect(inner, &run_id).await?;
                }
                Ok(seen)
            };
            let seen = match seen.await {
                Ok(seen) => seen,
                Err(why) => {
                    self.patience.after(inner, why).await?;
                    continue;
                }
            };
            self.patience = Patience::new();
            if let Some(why) = self.run.outbox.refusal() {
                return Err(RuntimeError::Refused(why));
            }
            return Ok(&self.last.insert((seen, moves)).0);
        }
    }

    /// Waits until the run may stand otherwise than it was `seen` to.
    async fn wait(&mut self, seen: &Seen, mut moves: Receiver<Id>) -> Result<(), RuntimeError> {
        let inner = self.run.runtime.ready()?;
        if seen.heads != self.heads {
            (self.poll, self.heads) = (POLL, seen.heads);
            self.unheld = None;
        }
        let mut wait = if seen.is_driven {
            SLOWEST_POLL
        } else {
            self.poll
        };
        let polls = inner.shared && (self.looks_again || !seen.is_driven);
        match &seen.unheld {
            Some(unheld) => {
                let waited = self.unheld.get_or_insert_with(Instant::now).elapsed();
                if waited >= UNHELD {
                    let (run_id, director) = (unheld.run_id.clone(), unheld.director.clone());
                    return Err(if unheld.is_new {
                        let waited = Some(waited);
                        RuntimeError::Unresolved {
                            run_id,
                            director,
                            waited,
                        }
                    } else {
                        RuntimeError::Unheld {
                            run_id,
                            director,
                            waited,
                        }
                    });
                }
                wait = wait.min(UNHELD - waited);
            }
            None => self.unheld = None,
        }
        tokio::select! {
            () = inner.closing.cancelled() => {}
            () = moved(&mut moves, &seen.tree) => {}
            () = tokio::time::sleep(wait), if polls => {
                self.poll = (self.poll * 2).min(SLOWEST_POLL);
            }
        }
        Ok(())
    }
}

/// The events of a [`Run`], as they come: see [`Run::follow`].
#[must_use = "it reads nothing until its `next` is awaited"]
pub struct Follow {
    run: Run,
    after: u64,
    next: VecDeque<Event>,
    /// The run ended, and all it wrote was read.
    is_over: bool,
    patience: Patience,
    poll: Duration,
}

impl fmt::Debug for Follow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Follow")
            .field("run", &self.run)
            .field("after", &self.after)
            .finish_non_exhaustive()
    }
}

impl Follow {
    /// The next event, or `None` once the run ended and all were given.
    /// Dropped while it waits, as in a `select!`, it loses nothing.
    ///
    /// A call that the run left under way when it ended may still write its
    /// answer after this said `None`.
    ///
    /// # Errors
    ///
    /// `no-such-run` once the run is deleted, and as [`Run::report`] when a
    /// store does not answer several times over. Ask again to go on.
    pub async fn next(&mut self) -> Result<Option<Event>, RuntimeError> {
        // What is kept of a read is kept in one go, after the last await of
        // it: whenever this is dropped, the next call goes on from there.
        loop {
            if let Some(event) = self.next.pop_front() {
                self.after = event.seq;
                return Ok(Some(event));
            }
            if self.is_over {
                return Ok(None);
            }
            let inner = self.run.runtime.ready()?;
            // Subscribed before looked, so no move falls between the two.
            let mut moves = inner.moves();
            let (events, ended) = match self.run.after(self.after).await {
                Ok(read) => read,
                Err(why) => {
                    self.patience.after(inner, why).await?;
                    continue;
                }
            };
            self.patience = Patience::new();
            self.is_over = ended;
            if ended || !events.is_empty() {
                (self.next, self.poll) = (events.into(), POLL);
                continue;
            }
            // Its log is as far as whatever keeps it from going on.
            let is_driven = inner.is_driven(&self.run.run_id)?;
            let wait = if is_driven { SLOWEST_POLL } else { self.poll };
            let tree = HashSet::from([self.run.run_id.clone()]);
            tokio::select! {
                () = inner.closing.cancelled() => {}
                () = moved(&mut moves, &tree) => {}
                () = tokio::time::sleep(wait), if inner.shared => {
                    self.poll = (self.poll * 2).min(SLOWEST_POLL);
                }
            }
        }
    }
}

impl Run {
    pub(super) fn new(runtime: LocalRuntime, run_id: Id) -> Self {
        let outbox = Arc::new(Outbox::new(runtime.inner.clone()));
        Self {
            runtime,
            run_id,
            outbox,
        }
    }

    #[cfg(test)]
    pub(super) fn inner(&self) -> &Arc<Inner> {
        &self.runtime.inner
    }

    /// Its id, to [`open`](LocalRuntime::open) it by.
    pub fn id(&self) -> &Id {
        &self.run_id
    }

    /// How it stands now.
    ///
    /// # Errors
    ///
    /// When a store does not answer, nothing goes on with the run
    /// ([`RuntimeError::Unresolved`]), or it was deleted (`no-such-run`).
    pub async fn report(&self) -> Result<RunReport, RuntimeError> {
        Ok(self.look(self.runtime.ready()?).await?.report)
    }

    /// Waits until it ended, or waits for what only a caller can send: a
    /// message, an answer to a gate, a signal. One that waits for a timer or
    /// a child is not settled. A call that timed out is still out, and keeps
    /// this waiting: to answer a person's gate, wait for [`gate`](Self::gate).
    ///
    /// # Errors
    ///
    /// As [`report`](Self::report), [`RuntimeError::Unheld`] through
    /// [`Runs`](crate::Runs) when no worker took up what waits for one, and
    /// [`RuntimeError::Refused`] when the run refused an input sent through
    /// this [`Run`] or its clones, such as the second answer to a gate. That is
    /// said once: the next call waits again. A run that failed is no error.
    pub async fn settled(&self) -> Result<RunReport, RuntimeError> {
        self.until(|report| is_settled(report.status, report.waiting_on))
            .await
    }

    /// Waits until it ended, however long a person takes.
    ///
    /// # Errors
    ///
    /// As [`settled`](Self::settled).
    pub async fn ended(&self) -> Result<RunReport, RuntimeError> {
        self.until(|report| !matches!(report.status, RunStatus::Pending | RunStatus::Running))
            .await
    }

    /// Waits until this gate is open, whatever else the run does, in the run
    /// or in one it started: the gate of a step of this name, the newest where
    /// there are several, such as `manager-2`, or that of a call of the tool
    /// of this name, the oldest where there are several, or one of this id.
    ///
    /// The name of a tool does not say what it is asked to do. Look at the
    /// call before you approve it, and answer the gate you looked at:
    ///
    /// ```
    /// # async fn approve(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// use corbits_core::{json, GateAnswer};
    ///
    /// let gate = run.gate("refund").await?;
    /// if let Some(call) = &gate.call {
    ///     println!("{} {}", call.name, json!(call.arguments)); // refund {"order":7,"euros":40}
    /// }
    /// run.answer(&gate, GateAnswer::approved()).await?;
    /// # Ok(()) }
    /// ```
    ///
    /// One that was answered through this [`Run`] or its clones is not given
    /// again.
    ///
    /// # Errors
    ///
    /// When it cannot come:
    ///
    /// - `run-ended` when the run completed;
    /// - [`RuntimeError::Failed`] with the run's own failure, or why it is
    ///   parked, and [`RuntimeError::Cancelled`];
    /// - `no-such-gate` when the run waits for a caller alone and does not
    ///   ask this: it says what the run does ask.
    ///
    /// And as [`settled`](Self::settled).
    pub async fn gate(&self, name: &str) -> Result<OpenGate, RuntimeError> {
        let mut watcher = Watcher::new(self);
        watcher.looks_again = true;
        loop {
            // Before it is looked at, so an answer sent since is not taken
            // for one whose gate closed.
            let answers = self.outbox.answers();
            let seen = watcher.look().await?;
            let gates = &seen.report.gates;
            self.outbox.were_cleared(&answers, |run_id, gate_id| {
                let is_it = |gate: &OpenGate| gate.run_id == *run_id && *gate.gate_id == *gate_id;
                gates.iter().any(is_it)
            });
            let is_new = |gate: &&OpenGate| !self.outbox.answered(&gate.run_id, &gate.gate_id);
            if let Some(gate) = meant(gates.iter().filter(is_new), name) {
                return Ok(gate.clone());
            }
            if let Some(why) = self.over(&seen.report, name).await? {
                return Err(why);
            }
            // It is parked as a whole, whatever it left under way.
            let own = gates.iter().filter(|gate| gate.run_id == self.run_id);
            if let Some(why) = own.filter(is_new).find_map(|gate| parked::why(gate)) {
                return Err(RuntimeError::Failed(why));
            }
            let inner = self.runtime.ready()?;
            let at_rest = match self.is_at_rest(inner, seen).await {
                Ok(at_rest) => at_rest,
                Err(why) => {
                    watcher.patience.after(inner, why).await?;
                    // Not only once it moves: it may never.
                    watcher.last = None;
                    continue;
                }
            };
            if at_rest {
                // One answered that its director leaves open is still asked.
                return match meant(gates, name) {
                    Some(gate) => Ok(gate.clone()),
                    None => Err(refuses(&seen.report, &seen.states, name)),
                };
            }
        }
    }

    /// Why a run that is over does not open this gate.
    async fn over(
        &self,
        report: &RunReport,
        name: &str,
    ) -> Result<Option<RuntimeError>, RuntimeError> {
        Ok(Some(match (report.status, &report.error) {
            (RunStatus::Pending | RunStatus::Running, _) => return Ok(None),
            (RunStatus::Cancelled, _) => RuntimeError::Cancelled,
            (_, Some(why)) => RuntimeError::Failed(why.clone()),
            _ => {
                let asked = self
                    .events()
                    .await?
                    .iter()
                    .any(|event| match &event.payload {
                        Payload::Decision(Decision::GateOpened(gate)) => asks(gate, name),
                        _ => false,
                    });
                let why = if asked {
                    format!("the run completed: {name} was asked, and is over")
                } else {
                    format!("the run completed, and never asked {name}")
                };
                RuntimeError::Refused(Failure::new("run-ended", why))
            }
        }))
    }

    /// Whether the run was `seen` to wait for a caller alone. Whoever works
    /// on it was asked for before its logs were read: one may have come
    /// between, and gone. So that is asked again, and then whether the logs
    /// are as they were read.
    async fn is_at_rest(&self, inner: &Inner, seen: &Seen) -> Result<bool, RuntimeError> {
        for (at, state) in seen.states.iter().enumerate() {
            let has_timer = state.timers.iter().any(|timer| !timer.fired);
            let is_busy = state.status.director_hash.is_none()
                || !state.in_flight.is_empty()
                || has_timer
                // Its parent is yet to hear that it ended.
                || (at > 0 && state.is_terminal());
            if is_busy {
                return Ok(false);
            }
        }
        for state in &seen.states {
            let Some(run_id) = &state.status.run_id else {
                return Ok(false);
            };
            let is_as_seen = inner.is_at_rest(run_id).await?
                && inner.stores.log.head(run_id).await? == state.head;
            if !is_as_seen {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Its events after the one of this number, as they come, until the run
    /// ends: 0 for all. Hand on [`seq`](Event::seq), and whoever was cut off
    /// goes on after it, in another process too. Those of runs it started are
    /// in their own logs.
    ///
    /// ```
    /// # async fn tell(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// let mut news = run.follow(0);
    /// while let Some(event) = news.next().await? {
    ///     println!("{event}"); // 14 step.failed charge, attempt 2: card declined
    /// }
    /// # Ok(()) }
    /// ```
    pub fn follow(&self, after: u64) -> Follow {
        Follow {
            run: self.clone(),
            after,
            next: VecDeque::new(),
            is_over: false,
            patience: Patience::new(),
            poll: POLL,
        }
    }

    /// Its next events after one, and whether these are the last there are.
    async fn after(&self, after: u64) -> Result<(Vec<Event>, bool), RuntimeError> {
        let inner = &self.runtime.inner;
        // Before the events, so none is missed of a run seen to have ended.
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        if state.head == 0 {
            return Err(RuntimeError::no_such_run(&self.run_id));
        }
        if state.head <= after {
            return Ok((Vec::new(), state.is_terminal()));
        }
        let read = inner
            .node
            .events_after(&self.run_id, after, READ_AHEAD, &inner.stop);
        let events = read.await?;
        let is_all = events.last().is_some_and(|last| last.seq >= state.head);
        Ok((events, is_all && state.is_terminal()))
    }

    /// Where it stands: which step it waits at, for what and since when, who
    /// works on it, and why it failed or is parked.
    ///
    /// # Errors
    ///
    /// When a store does not answer, and `no-such-run` when it was deleted.
    pub async fn standing(&self) -> Result<Standing, RuntimeError> {
        let inner = self.runtime.ready()?;
        let holder = inner.holder(&self.run_id).await?;
        let (mut unheld_for, mut unheard) = (None, Vec::new());
        if holder.is_none() {
            unheld_for = inner.unheld_for(&self.run_id).await?;
            unheard = inner.node.unheard(&self.run_id, &inner.stop).await?;
        }
        let log = self.events().await?;
        let last = log.last();
        let last = last.ok_or_else(|| RuntimeError::no_such_run(&self.run_id))?;
        let hands = Hands {
            holder,
            unheld_for,
            unheard,
        };
        Ok(Standing::read(&log, last, (inner.clock)(), hands))
    }

    /// The name of the director that decides it.
    pub(crate) async fn director(&self) -> Result<Option<String>, RuntimeError> {
        let inner = self.runtime.ready()?;
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        Ok(state.status.director_ref.as_ref().map(ToString::to_string))
    }

    /// How `director` does not fit it.
    pub(crate) async fn misfit(
        &self,
        director: &(impl Director + ?Sized),
    ) -> Result<Option<Misfit>, RuntimeError> {
        // With the director's own modules: without them each of its events
        // would be one of a module that is absent.
        let modules: Vec<&dyn Module> = director.modules().iter().map(|held| &**held).collect();
        let mut state = RunState::default();
        for event in self.events().await? {
            if let Err(why) = reduce_with(&mut state, &modules, &event) {
                let why = Failure::new("director-error", why.to_string());
                return Ok(Some(Misfit::Unread(why)));
            }
        }
        // It may have ended, or been deleted, since it was listed.
        if state.is_terminal() || state.head == 0 {
            return Ok(None);
        }
        Ok(director.fits(&state).err())
    }

    /// How what is held here does not fit it.
    pub(super) async fn misfit_here(&self) -> Result<Option<Misfit>, RuntimeError> {
        let inner = self.runtime.ready()?;
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        match parked::resolve(&*inner.held, &self.run_id, &state) {
            Some(held) => self.misfit(&*held).await,
            None => Ok(None),
        }
    }

    /// How the run and those it started stand. What the stores say waits is
    /// asked before what is driven, and that before the logs are read, so an
    /// input is seen waiting, being taken, or in the log.
    async fn look(&self, inner: &Arc<Inner>) -> Result<Seen, RuntimeError> {
        let (mut waits, mut works, mut heads) = (false, false, 0);
        let mut unheld = None;
        let mut states = Vec::new();
        let mut tree = HashSet::from([self.run_id.clone()]);
        let mut ids = vec![self.run_id.clone()];
        while let Some(id) = ids.pop() {
            let has_input = inner.has_input(&id).await?;
            waits |= has_input;
            let is_driven = inner.is_driven(&id)?;
            let state = inner.node.state(&id, &inner.stop).await?;
            works |= is_driven;
            heads += state.head;
            if state.is_terminal() {
                // It may have ended in another process.
                inner.held.forget(&id);
            }
            if inner.is_front && unheld.is_none() && !state.is_terminal() {
                let is_new = is_untaken(&state);
                let has_work = is_new
                    || has_input
                    || (!state.in_flight.is_empty() && inner.is_abandoned(&id).await?);
                if has_work && inner.holder(&id).await?.is_none() {
                    let director = state.status.director_ref.as_ref();
                    unheld = Some(Unheld {
                        run_id: id,
                        director: director.map(ToString::to_string).unwrap_or_default(),
                        is_new,
                    });
                }
            }
            let children = children_to_look_up(&state).into_iter();
            ids.extend(
                children
                    .filter(|child| tree.insert((*child).clone()))
                    .cloned(),
            );
            states.push(state);
        }
        if states[0].status.run_id.is_none() {
            return Err(RuntimeError::no_such_run(&self.run_id));
        }
        let all: Vec<&RunState> = states.iter().collect();
        Ok(Seen {
            report: run_report_in_words(all[0], &all, waits || works),
            states,
            tree,
            heads,
            is_driven: works,
            unheld,
        })
    }

    async fn until(&self, done: impl Fn(&RunReport) -> bool) -> Result<RunReport, RuntimeError> {
        let mut watcher = Watcher::new(self);
        loop {
            let seen = watcher.look().await?;
            if done(&seen.report) {
                return Ok(seen.report.clone());
            }
        }
    }

    async fn push(&self, run_id: &Id, input: Value) -> Result<(), RuntimeError> {
        let head = self.runtime.ready()?.stores.log.head(run_id).await?;
        self.push_after(head, run_id, input).await
    }

    /// Sends an input whose record, once there is one, is after `head`.
    async fn push_after(&self, head: u64, run_id: &Id, input: Value) -> Result<(), RuntimeError> {
        let inner = self.runtime.ready()?;
        let input_id = input["data"]["inputId"].as_str().unwrap_or_default();
        let input_id = InputId::new(input_id).map_err(|why| RuntimeError::invalid(&why))?;
        // Known before it is queued, or its refusal could come first.
        let gate_id = input["data"]["gateId"].as_str().map(ToOwned::to_owned);
        let sent = Sent::new(run_id.clone(), input_id, gate_id, head);
        inner.mailbox.add(sent.clone());
        self.outbox.add(sent.clone());
        let pushed = inner.node.push_input(run_id, input, None, &inner.stop);
        if let Err(why) = pushed.await {
            inner.mailbox.take_back(&sent);
            self.outbox.take_back(&sent);
            return Err(why.into());
        }
        inner.retry(run_id);
        Ok(())
    }

    async fn push_new(&self, run_id: &Id, kind: &str, mut data: Value) -> Result<(), RuntimeError> {
        data["inputId"] = json!(random_id());
        self.push(run_id, json!({ "kind": kind, "data": data }))
            .await
    }

    /// Makes a run of its own that begins with the first `through` events of
    /// this one, as if it had come no further: one [sent](Self::send) something
    /// else goes another way, and this one is as it was. The cut is where
    /// events that were written together end, such as just before an input.
    ///
    /// # Errors
    ///
    /// `invalid-request` inside what was written together, naming where it may
    /// be cut, `not-found` past its end, and a refusal when a value of what is
    /// copied was erased.
    pub async fn fork(&self, through: u64) -> Result<Self, RuntimeError> {
        let inner = self.runtime.ready()?;
        let forked = inner.node.fork(&self.run_id, through, None, &inner.stop);
        self.runtime.open(&forked.await?).await
    }

    /// The run a step of this one started, by the step's own name: `writer`,
    /// or `writer-2` for the second step of that name. Of a step that was
    /// tried again it is the last run.
    ///
    /// It looks once and does not wait: before the step begins there is none.
    ///
    /// # Errors
    ///
    /// `not-found` when no step of that name has started one, naming those
    /// that have, [`RuntimeError::Failed`] when the run failed before any did,
    /// and when a store does not answer.
    pub async fn child(&self, step: &str) -> Result<Self, RuntimeError> {
        let state = self.state().await?;
        let children = spawn_order(&state);
        let named = |child: &&&ChildView| child.step_id.as_deref() == Some(step);
        if let Some(child) = children.iter().rev().find(named) {
            return self.runtime.open(&child.child_run_id).await;
        }
        let steps = children.iter().filter_map(|child| child.step_id.as_deref());
        let steps: Vec<&str> = steps.collect();
        let failure = state.status.error.as_ref();
        let started = match (&*steps.join(", "), failure) {
            ("", Some(why)) => return Err(RuntimeError::Failed(why.clone())),
            ("", None) => "it started none".to_owned(),
            (steps, None) => format!("these did: {steps}"),
            (steps, Some(why)) => format!("these did: {steps}; the run failed: {why}"),
        };
        let why = format!(
            "no step {step} of run {} started a run; {started}",
            self.run_id
        );
        Err(RuntimeError::Refused(Failure::new("not-found", why)))
    }

    /// Takes some of it away for good: every value of an ended run, or those
    /// named of any, whose events then say that they are gone, or the whole
    /// run: see [`Removal`]. A value goes when it is in a blob, as
    /// [`Event::spilled`] tells.
    ///
    /// ```
    /// use corbits_core::Removal;
    ///
    /// # async fn erase(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// run.ended().await?;
    /// run.remove(&Removal::values()).await?;
    /// # Ok(()) }
    /// ```
    ///
    /// # Errors
    ///
    /// As [`Node::remove`](crate::node::Node::remove): `run-live` for what
    /// only an ended run can lose, `value-in-use` for a value it still works
    /// with, `values-inline` where a value is in its event.
    pub async fn remove(&self, what: &Removal) -> Result<(), RuntimeError> {
        let inner = self.runtime.ready()?;
        let removed = inner.node.remove(&self.run_id, what, &inner.stop).await;
        let why = match removed.map_err(RuntimeError::from) {
            Err(RuntimeError::Refused(why)) if why.code() == Some("run-live") => why,
            done => return done,
        };
        let unheard = inner.node.unheard(&self.run_id, &inner.stop).await?;
        if !unheard.iter().any(|kind| kind == "input.cancel") {
            return Err(RuntimeError::Refused(why));
        }
        let message = format!(
            "run {} was cancelled and has not ended yet: wait for it by `ended`",
            self.run_id
        );
        Err(RuntimeError::Refused(Failure { message, ..why }))
    }

    /// Puts bytes beside the run, `image/png` say, and answers what an answer
    /// or a message to it names them by: a block of an answer, or an
    /// [`Attachment`](crate::event::shapes::Attachment). For the input of a run
    /// that is yet to start, [`Stores::attach`](crate::Stores::attach) does so.
    ///
    /// # Errors
    ///
    /// As [`Stores::attach`](crate::Stores::attach).
    pub async fn attach(
        &self,
        bytes: &[u8],
        media_type: &str,
    ) -> Result<MediaSource, RuntimeError> {
        let inner = self.runtime.ready()?;
        inner.stores.attach(&self.run_id, bytes, media_type).await
    }

    /// Sends it a message: a text, or an [`InboundMessage`] with a sender, a
    /// subject or attached files. An empty text is a message too.
    ///
    /// ```
    /// use corbits_core::event::shapes::InboundMessage;
    ///
    /// # async fn send(run: corbits_core::Run) -> Result<(), corbits_core::RuntimeError> {
    /// let mut message = InboundMessage::from("Book the room.");
    /// message.from = Some("ada".into());
    /// run.send(message).await?;
    /// # Ok(()) }
    /// ```
    ///
    /// # Errors
    ///
    /// `run-ended` once it ended.
    pub async fn send(&self, message: impl Into<InboundMessage>) -> Result<(), RuntimeError> {
        let message = json!({ "message": message.into() });
        self.push_new(&self.run_id, "input.message", message).await
    }

    /// Answers a gate that [`gate`](Self::gate) or its report gave, a child's
    /// included, or one of the run itself: by its id, or by the step or the
    /// tool it is of, as [`gate`](Self::gate) finds one. Of several calls of
    /// one tool each answer is for the next, so look at a gate's `call` and
    /// answer that gate where it matters which.
    ///
    /// # Errors
    ///
    /// `not-found` when no such gate is open, naming those that are, and
    /// `invalid-request` for an answer of the wrong kind.
    pub async fn answer(
        &self,
        gate: impl Into<GateAt<'_>>,
        answer: GateAnswer,
    ) -> Result<(), RuntimeError> {
        let GateAt { run_id, gate_id } = gate.into();
        let is_named = run_id.is_none();
        let data = json!({ "gateId": gate_id, "answer": answer });
        let run_id = run_id.unwrap_or(&self.run_id);
        let mut refused = match self.push_new(run_id, "input.answer", data.clone()).await {
            Err(RuntimeError::Refused(why)) if why.code() == Some("not-found") => why,
            done => return done,
        };
        // It is the id of no open gate, so perhaps the name of one.
        if is_named {
            if let Some(gate_id) = self.meant_here(gate_id).await? {
                let mut data = data;
                data["gateId"] = json!(gate_id);
                match self.push_new(run_id, "input.answer", data).await {
                    // It was answered elsewhere since it was looked at.
                    Err(RuntimeError::Refused(why)) if why.code() == Some("not-found") => {
                        refused = why;
                    }
                    done => return done,
                }
            }
        }
        // What it says first is the refusal, whether or not the run reads.
        let gates = self.report().await.map(|report| report.gates);
        let gates = gates.unwrap_or_default();
        let open = gates.iter().filter(|gate| gate.run_id == *run_id);
        let message = match &*listed(open.map(|gate| &**gate)) {
            "" => refused.message.clone(),
            open => format!("{}: it asks {open}", refused.message),
        };
        Err(RuntimeError::Refused(Failure { message, ..refused }))
    }

    /// The gate of the run itself that this name, no id of an open one, is
    /// for, but for those answered through this [`Run`] already.
    async fn meant_here(&self, name: &str) -> Result<Option<Id>, RuntimeError> {
        let inner = self.runtime.ready()?;
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        let is_new = |open: &&GateView| !self.outbox.answered(&self.run_id, &open.gate.gate_id);
        let gates = state.gates.iter().filter(is_new);
        let found = meant(gates, name);
        let found = found.map(|open| open.gate.gate_id.clone());
        if found.is_some() && was_opened(&self.events().await?, name) {
            return Ok(None);
        }
        Ok(found)
    }

    /// Waits until it ended, and reads what it completed with. An agent
    /// completes with text, which is read as the JSON in it when `T` is no
    /// text.
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Failed`] with the run's own failure,
    /// [`RuntimeError::Cancelled`], [`RuntimeError::Value`] for an output
    /// that is no `T`, and as [`report`](Self::report).
    pub async fn output<T: serde::de::DeserializeOwned>(&self) -> Result<T, RuntimeError> {
        let report = self.ended().await?;
        if report.status == RunStatus::Cancelled {
            return Err(RuntimeError::Cancelled);
        }
        if let Some(why) = report.error {
            return Err(RuntimeError::Failed(why));
        }
        let output = report.output.unwrap_or_default();
        Ok(read_text("the run's output", &output)?)
    }

    /// Gives it a signal it waits for.
    ///
    /// # Errors
    ///
    /// `run-ended` once it ended.
    pub async fn signal(
        &self,
        name: impl AsRef<str>,
        payload: impl Serialize,
    ) -> Result<(), RuntimeError> {
        let payload = written("the signal's payload", &payload)?;
        let name = name.as_ref();
        let data = json!({ "signalName": name, "signalId": random_id(), "payload": payload });
        self.push_new(&self.run_id, "input.signal", data).await
    }

    /// Sends it an input of a module.
    ///
    /// # Errors
    ///
    /// `unknown-module` when the run declares no such module, and `run-ended`
    /// once it ended.
    pub async fn send_input<T: Serialize>(
        &self,
        input: InputName<T>,
        data: &T,
    ) -> Result<(), RuntimeError> {
        let data = written(&input.to_string(), data)?;
        self.push(&self.run_id, input.sent(&random_id(), &data))
            .await
    }

    /// Sends it an input of a module under an id its sender gave it, such as
    /// a webhook's. One that is delivered again is taken once.
    ///
    /// # Errors
    ///
    /// As [`send_input`](Self::send_input), and `invalid-request` for an id
    /// that is none.
    pub async fn send_input_as<T: Serialize>(
        &self,
        id: &str,
        input: InputName<T>,
        data: &T,
    ) -> Result<(), RuntimeError> {
        let data = written(&input.to_string(), data)?;
        // An earlier delivery may have been recorded at any place.
        self.push_after(0, &self.run_id, input.sent(id, &data))
            .await
    }

    /// Asks it to end, at once. [`stop`](Self::stop) has a workflow undo what
    /// it did first.
    ///
    /// It ends without a worker too, one nobody ever took included: when none
    /// has taken the cancel after 5 seconds, it is ended for them, by any
    /// runtime of its stores or by this process. So a command that cancels a run
    /// awaits [`ended`](Self::ended) before it exits.
    ///
    /// # Errors
    ///
    /// `run-ended` once it ended.
    pub async fn cancel(&self, reason: impl Into<String>) -> Result<(), RuntimeError> {
        let data = json!({ "reason": reason.into(), "origin": CancelOrigin::Operator });
        self.push_new(&self.run_id, "input.cancel", data).await?;
        self.runtime.inner.see_out(&self.run_id);
        Ok(())
    }

    /// Ends a [`Workflow`](crate::Workflow) in good order: what its function
    /// waits for is let go, what it did is undone, and it fails as `stopped`,
    /// with this reason. Wait for that by [`ended`](Self::ended). A
    /// [`cancel`](Self::cancel) ends any run at once, and undoes nothing. A
    /// parked run of a document, which has nothing to undo by, fails: its gate
    /// is denied.
    ///
    /// Only a worker that holds the workflow can undo by it, so a stop waits for
    /// one, however long. To end a run that no worker takes, cancel it.
    ///
    /// # Errors
    ///
    /// `unknown-module` for a run of any other director, and `run-ended` once
    /// it ended.
    pub async fn stop(&self, reason: impl Into<String>) -> Result<(), RuntimeError> {
        let reason = reason.into();
        let gate_id = self.parked_at().await?;
        match gate_id.filter(|gate_id| gate_id.starts_with(crate::document::GATE)) {
            Some(gate_id) => self.answer(&*gate_id, GateAnswer::denied(reason)).await,
            None => self.send_input(STOP, &Stop::because(reason)).await,
        }
    }

    /// Has a parked run tried again now, by approving the gate it is parked at.
    /// It goes back to the version it last went on under where whoever works on
    /// it holds that, and is else decided by the one they have: a
    /// [`Workflow`](crate::Workflow) that does not fit it parks it again, and a
    /// document goes on with it under its own steps.
    ///
    /// # Errors
    ///
    /// `not-parked` when it is not, with what it waits for.
    pub async fn resume(&self) -> Result<(), RuntimeError> {
        let Some(gate_id) = self.parked_at().await? else {
            let standing = self.standing().await?;
            let waits = match (standing.status, standing.waits_for()) {
                (RunStatus::Pending | RunStatus::Running, waits) if waits.is_empty() => {
                    "it goes on".into()
                }
                (RunStatus::Pending | RunStatus::Running, waits) => format!("it waits for {waits}"),
                (ended, _) => format!("it {}", ended.as_str()),
            };
            let why = format!("the run is not parked: {waits}");
            return Err(RuntimeError::Refused(Failure::new("not-parked", why)));
        };
        if self.outbox.answered(&self.run_id, &gate_id) {
            // It is being tried already.
            return Ok(());
        }
        self.answer(&*gate_id, GateAnswer::approved()).await
    }

    /// The gate it is parked at.
    async fn parked_at(&self) -> Result<Option<Id>, RuntimeError> {
        let inner = self.runtime.ready()?;
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        if state.status.run_id.is_none() {
            return Err(RuntimeError::no_such_run(&self.run_id));
        }
        let parked = parked::gate_now(&state).map(|gate| gate.gate_id.clone());
        Ok(parked.filter(|_| !state.is_terminal()))
    }

    /// The state its log folds to, that of the modules of its director
    /// included when this runtime holds the director.
    ///
    /// # Errors
    ///
    /// When a store does not answer.
    pub async fn state(&self) -> Result<RunState, RuntimeError> {
        let inner = &self.runtime.inner;
        let state = inner.node.state(&self.run_id, &inner.stop).await?;
        let director = parked::resolve(&*inner.held, &self.run_id, &state);
        let Some(director) = director.filter(|held| !held.modules().is_empty()) else {
            return Ok(state);
        };
        let modules: Vec<&dyn Module> = director.modules().iter().map(|held| &**held).collect();
        let mut state = RunState::default();
        for event in self.events().await? {
            reduce_with(&mut state, &modules, &event).map_err(|why| RuntimeError::store(&why))?;
        }
        Ok(state)
    }

    /// Its log, with each large value where it was, unless it was erased.
    ///
    /// # Errors
    ///
    /// When a store does not answer.
    pub async fn events(&self) -> Result<Vec<Event>, RuntimeError> {
        let inner = &self.runtime.inner;
        Ok(inner.node.events(&self.run_id, &inner.stop).await?)
    }
}

/// Whether no worker has ever had the run of this state.
fn is_untaken(state: &RunState) -> bool {
    state.status.status == RunStatus::Running && state.status.director_hash.is_none()
}

/// Why a run at rest does not open this gate: what it waits for in its place.
fn refuses(report: &RunReport, states: &[RunState], name: &str) -> RuntimeError {
    // One parked below it holds it up.
    if let Some(why) = report.gates.iter().find_map(|gate| parked::why(gate)) {
        return RuntimeError::Failed(why);
    }
    let asked = listed(report.gates.iter().map(|gate| &**gate));
    let (what, asks) = match report.waiting_on {
        _ if !asked.is_empty() => ("a person", format!(": it asks {asked}")),
        Some(WaitingOn::Signal | WaitingOn::Input) => {
            let awaited = states.iter().flat_map(|state| &state.signals.awaited);
            let awaited: Vec<&str> = awaited.map(|wait| &*wait.signal_name).collect();
            ("a signal", format!(": it awaits {}", awaited.join(", ")))
        }
        _ => ("a message", String::new()),
    };
    let why = format!("the run waits for {what} and does not ask {name}{asks}");
    RuntimeError::Refused(Failure::new("no-such-gate", why))
}
