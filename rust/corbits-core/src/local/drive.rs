//! What goes on in the background: each run with something to do has one
//! task, which takes it as far as it goes and then ends.

use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tokio::runtime::Handle;
use tokio::sync::{broadcast, Notify, Semaphore, SemaphorePermit};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::held::Held;
use super::sent::Mailbox;
use super::{Hear, RuntimeError};
use crate::event::{Failure, Id, InputId, Name};
use crate::executor::{Executor, RunOutcome};
use crate::heard::{Heard, OnEvent};
use crate::locks::lock;
use crate::node::drive::{Look, Served};
use crate::node::duties::PushDuty;
use crate::node::{Node, NodeError};
use crate::ports::stores::Stores;
use crate::ports::{Holder, WaitingRequest};
use crate::standing::FailedAt;
use crate::state::RunState;
use crate::time::Clock;

/// The first wait after something could not be done, doubled for each one
/// after.
pub(super) const BACKOFF: Duration = Duration::from_millis(20);
const LONGEST_BACKOFF: Duration = Duration::from_secs(5);
/// How many failures in a row make a store's trouble worth telling.
pub(super) const TOLD_AFTER: u32 = 5;
/// How long a shutdown waits for what a run still owes others, once the run
/// itself has stopped.
const GRACE: Duration = Duration::from_secs(5);
/// The least time from one look for a cancel of a run left alone to the next.
pub(super) const CANCEL_GAP: Duration = Duration::from_secs(1);
/// How many moves of runs a waiting caller may fall behind on before it
/// looks for itself.
const MOVES: usize = 1024;

/// Waits longer each time, up to a limit.
#[derive(Debug)]
pub(super) struct Backoff(Duration);

impl Backoff {
    pub fn new() -> Self {
        Self(BACKOFF)
    }

    pub fn next(&mut self) -> Duration {
        let wait = self.0;
        self.0 = (wait * 2).min(LONGEST_BACKOFF);
        wait
    }
}

/// Why a run is to be gone on with.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Because {
    /// It was started, or an input came for it.
    Input,
    /// Whoever had it left it unfinished, maybe before it did what the log
    /// says is owed: its children started, its timers queued.
    Left,
    /// The runtime knows of something owed.
    Owed,
}

/// Whether to look if a cancel came for a run.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Cancel {
    /// It is gone on with whatever came.
    NoMatter,
    Now,
    /// It was looked at a moment ago.
    Later,
}

/// A run being driven.
#[derive(Default)]
struct Active {
    /// Something came for it since it was last looked at.
    again: bool,
    owed: bool,
    /// Ends the wait of a run that only waits for its time to be up.
    woken: Arc<Notify>,
    /// Whether every child of it started, once that was seen to: one that
    /// did not never will.
    children: Option<Result<(), RuntimeError>>,
}

/// What keeps a run from going on, or did when it was last tried.
struct Trouble {
    why: RuntimeError,
    /// Nothing was tried since, so whoever waits for the run is told.
    stands: bool,
    /// Trying again changes nothing until a caller does something about it.
    parked: bool,
    /// When it was last looked whether a cancel came for it.
    looked: Option<Instant>,
    /// The inputs it was gone on with for since. A node pushes what it owes
    /// again until the log shows it taken, which is no news the second time.
    given: HashSet<InputId>,
}

impl Trouble {
    /// Whether the run is left to a runtime that can go on with it: nobody
    /// here holds its director, or the one held cannot serve it.
    fn is_left(&self) -> bool {
        let is_left = matches!(
            self.why,
            RuntimeError::Unresolved { .. } | RuntimeError::Refused(_)
        );
        self.parked && is_left
    }

    /// Whether telling of `why` too would tell nothing new.
    fn is(&self, why: &RuntimeError) -> bool {
        match (&self.why, why) {
            // The words of a store's failures may differ each time.
            (RuntimeError::Store(_), RuntimeError::Store(_)) => true,
            (told, why) => told.to_string() == why.to_string(),
        }
    }
}

#[derive(Default)]
struct Driven {
    active: HashMap<Id, Active>,
    troubles: HashMap<Id, Trouble>,
}

/// How far one step took a run.
enum Step {
    Rests,
    Ended,
    /// Another executor holds it, and what becomes of an input is not known.
    Busy,
    /// It goes no further in this runtime, and why. The node ends the run
    /// after `due`, if it does.
    Kept {
        why: RuntimeError,
        due: Option<Duration>,
    },
}

pub(super) struct Inner {
    /// Whom the executor holds runs as.
    pub name: Name,
    pub node: Node,
    pub executor: Executor,
    pub held: Arc<Held>,
    /// As they were given: what an executor and a node put before them is
    /// theirs.
    pub stores: Stores,
    /// Another process may work on the same runs.
    pub shared: bool,
    /// It drives none of the runs, and holds no code of theirs.
    pub is_front: bool,
    pub clock: Clock,
    /// As many as may be worked on at once.
    turns: Option<Semaphore>,
    drain: Duration,
    pub hear: Option<Hear>,
    pub on_event: Option<Arc<OnEvent>>,
    pub mailbox: Mailbox,
    driven: Mutex<Driven>,
    /// A run was let go of: nothing drives any.
    idle: Notify,
    /// Tells every run that may stand otherwise than it did.
    moved: broadcast::Sender<Id>,
    /// The tokio runtime the runs are driven on.
    on: OnceLock<Handle>,
    /// The runs an earlier process left were each looked at.
    pub taken_up: CancellationToken,
    /// Nothing new is begun.
    pub closing: CancellationToken,
    /// What is under way is dropped.
    pub stop: CancellationToken,
}

/// A run's place among those driven, given up however its task ends.
struct Driving {
    inner: Arc<Inner>,
    run_id: Id,
    /// Given up already: another task may drive the run by now.
    let_go: bool,
}

impl Drop for Driving {
    fn drop(&mut self) {
        if !self.let_go {
            let mut panicked = None;
            let mut driven = lock(&self.inner.driven);
            driven.active.remove(&self.run_id);
            if std::thread::panicking() {
                // A store of the caller's own did, and would again.
                let why = format!("what drove run {} panicked", self.run_id);
                let why = RuntimeError::Store(why);
                panicked = Some(why.clone());
                let trouble = Trouble {
                    why,
                    stands: true,
                    parked: true,
                    looked: None,
                    given: HashSet::new(),
                };
                driven.troubles.insert(self.run_id.clone(), trouble);
            }
            drop(driven);
            if let (Some(why), Some(on)) = (panicked, self.inner.on.get()) {
                // By a task of its own: to panic here again ends the process.
                let (inner, run_id) = (self.inner.clone(), self.run_id.clone());
                on.spawn(async move { inner.tell(Some(&run_id), &why) });
            }
        }
        self.inner.idle.notify_waiters();
        self.inner.moved(&self.run_id);
    }
}

pub(super) struct Parts {
    pub name: Name,
    pub node: Node,
    pub executor: Executor,
    pub held: Arc<Held>,
    pub stores: Stores,
    pub shared: bool,
    pub is_front: bool,
    pub clock: Clock,
    pub concurrency: Option<usize>,
    pub drain: Duration,
    pub hear: Option<Hear>,
    pub on_event: Option<Arc<OnEvent>>,
}

impl Inner {
    pub fn new(parts: Parts) -> Self {
        Self {
            name: parts.name,
            node: parts.node,
            executor: parts.executor,
            held: parts.held,
            stores: parts.stores,
            shared: parts.shared,
            is_front: parts.is_front,
            clock: parts.clock,
            turns: parts
                .concurrency
                .map(|runs| Semaphore::new(runs.min(Semaphore::MAX_PERMITS))),
            drain: parts.drain,
            hear: parts.hear,
            on_event: parts.on_event,
            mailbox: Mailbox::default(),
            driven: Mutex::default(),
            idle: Notify::new(),
            moved: broadcast::Sender::new(MOVES),
            on: OnceLock::new(),
            taken_up: CancellationToken::new(),
            closing: CancellationToken::new(),
            stop: CancellationToken::new(),
        }
    }

    /// Begins to drive runs, once there is a tokio runtime to do it on: a
    /// runtime built outside of one begins when it is first used.
    pub fn begin(self: &Arc<Self>) {
        if self.is_front {
            return;
        }
        let Ok(handle) = Handle::try_current() else {
            return;
        };
        if self.on.set(handle.clone()).is_ok() {
            handle.spawn(self.clone().watch());
            handle.spawn(self.clone().take_up_unfinished());
        }
    }

    pub fn moved(&self, run_id: &Id) {
        // Nobody may be waiting.
        let _ = self.moved.send(run_id.clone());
    }

    pub fn moves(&self) -> broadcast::Receiver<Id> {
        self.moved.subscribe()
    }

    pub fn tell(&self, run_id: Option<&Id>, why: &RuntimeError) {
        if let Some(hear) = &self.hear {
            // One that panics said so by the panic hook, and is no reason to
            // stop the run it was told of.
            let _ = catch_unwind(AssertUnwindSafe(|| hear(run_id, why)));
        }
    }

    /// Tells of what was just appended to a run: once, whichever process
    /// goes on with it.
    pub async fn heard(&self, run_id: &Id, heard: Heard) {
        if let Some(why) = heard.tell(self.on_event.as_deref()) {
            self.tell(Some(run_id), &RuntimeError::Panicked(why));
        }
        if let Some(why) = heard.parked {
            self.tell(Some(run_id), &RuntimeError::Refused(why));
        }
        if let (Some(why), Some(_)) = (heard.failed, &self.hear) {
            // Where the log does not answer, the step is not known.
            let log = self.node.events(run_id, &self.stop).await;
            let failed = FailedAt::of(&log.unwrap_or_default(), &why);
            self.tell(Some(run_id), &RuntimeError::FailedAt(Box::new(failed)));
        }
    }

    /// Goes on with a run in the background, unless nothing would come of
    /// it. One being driven already is looked at again before it is let go.
    pub fn go_on(self: &Arc<Self>, run_id: &Id, because: Because) {
        let Some(handle) = self.on.get() else {
            return;
        };
        {
            let mut driven = lock(&self.driven);
            // Under the lock a shutdown begins under, so it waits for this.
            if self.closing.is_cancelled() {
                return;
            }
            let Driven { active, troubles } = &mut *driven;
            if let Some(trouble) = troubles.get_mut(run_id) {
                if trouble.parked {
                    return;
                }
                trouble.stands &= active.contains_key(run_id);
            }
            if let Some(active) = active.get_mut(run_id) {
                active.again = true;
                active.owed |= because == Because::Owed;
                active.woken.notify_one();
                return;
            }
            let begun = Active {
                owed: because != Because::Input,
                ..Active::default()
            };
            active.insert(run_id.clone(), begun);
        }
        let mut driving = Driving {
            inner: self.clone(),
            run_id: run_id.clone(),
            let_go: false,
        };
        handle.spawn(async move {
            driving.let_go = tokio::select! {
                biased;
                () = driving.inner.stop.cancelled() => false,
                let_go = driving.inner.drive(&driving.run_id) => let_go,
            };
        });
    }

    /// Goes on with a run that a caller did something about: whatever kept
    /// it before is tried again.
    pub fn retry(self: &Arc<Self>, run_id: &Id) {
        let mut because = Because::Input;
        if let Some(trouble) = lock(&self.driven).troubles.get_mut(run_id) {
            (trouble.stands, trouble.parked) = (false, false);
            // Whatever failed may have been what it is owed.
            because = Because::Owed;
        }
        self.go_on(run_id, because);
    }

    /// Has the node end a run that was cancelled, should no worker take the
    /// cancel: for one that drives no run, and so has no watch that would.
    pub fn see_out(self: &Arc<Self>, run_id: &Id) {
        if !self.is_front {
            return;
        }
        let (inner, run_id) = (self.clone(), run_id.clone());
        tokio::spawn(async move {
            let mut backoff = Backoff::new();
            while !inner.closing.is_cancelled() {
                let wait = match inner.node.settle(&run_id, &inner.stop).await {
                    Ok(look) if look.ended => return inner.moved(&run_id),
                    Ok(Look { due_in_ms: due, .. }) => {
                        match (due, inner.has_input(&run_id).await) {
                            // Whoever had it took the cancel.
                            (None, Ok(false)) => return,
                            (None, _) => backoff.next(),
                            (Some(ms), _) => Duration::from_millis(ms.unsigned_abs()).max(BACKOFF),
                        }
                    }
                    Err(_) => backoff.next(),
                };
                inner.rest(wait).await;
            }
        });
    }

    /// Whether to look now if a cancel came for a run that is left to another
    /// runtime: no other input changes that, and the node ends one that was
    /// cancelled.
    pub fn looks_for_cancel(&self, run_id: &Id) -> Cancel {
        let mut driven = lock(&self.driven);
        let trouble = driven.troubles.get_mut(run_id);
        let Some(trouble) = trouble.filter(|trouble| trouble.is_left()) else {
            return Cancel::NoMatter;
        };
        if trouble.looked.is_some_and(|at| at.elapsed() < CANCEL_GAP) {
            return Cancel::Later;
        }
        trouble.looked = Some(Instant::now());
        Cancel::Now
    }

    /// Goes on with the runs left to another runtime, now that one more
    /// director is held here.
    pub fn retry_left(self: &Arc<Self>) {
        let left: Vec<Id> = {
            let driven = lock(&self.driven);
            let left = driven
                .troubles
                .iter()
                .filter(|(_, trouble)| trouble.is_left());
            left.map(|(run_id, _)| run_id.clone()).collect()
        };
        for run_id in left {
            self.retry(&run_id);
        }
    }

    /// Whether a run is being driven here, or what keeps it from going on.
    pub fn is_driven(&self, run_id: &Id) -> Result<bool, RuntimeError> {
        let driven = lock(&self.driven);
        match driven.troubles.get(run_id) {
            Some(trouble) if trouble.stands => Err(trouble.why.clone()),
            _ => Ok(driven.active.contains_key(run_id)),
        }
    }

    /// How many runs are in trouble, or were when last tried.
    pub fn troubled(&self) -> usize {
        lock(&self.driven).troubles.len()
    }

    /// Drops what is remembered of the troubles of every run but `listed`.
    pub fn keep_troubles(&self, listed: impl Fn(&Id) -> bool) {
        let mut driven = lock(&self.driven);
        let Driven { active, troubles } = &mut *driven;
        troubles.retain(|run_id, _| active.contains_key(run_id) || listed(run_id));
    }

    /// Drops everything held in memory of a run that was erased or deleted.
    pub fn forget(&self, run_id: &Id) {
        self.executor.forget(run_id);
        self.held.forget(run_id);
        lock(&self.driven).troubles.remove(run_id);
        self.mailbox.forget(run_id);
    }

    /// Takes a run as far as it goes now, however long its stores fail, and
    /// answers whether it let go of it.
    async fn drive(self: &Arc<Self>, run_id: &Id) -> bool {
        let mut backoff = Backoff::new();
        let mut failures = 0;
        while !self.closing.is_cancelled() {
            let learned = self.held.directors.learned();
            // Before the lease is, so one that waits for its turn here can be
            // had by another process.
            let Some(turn) = self.turn().await else {
                return false;
            };
            let stepped = self.step(run_id).await;
            drop(turn);
            let stepped = match stepped {
                Ok(step) => self.mailbox.collect(self, run_id).await.map(|()| step),
                failed => failed,
            };
            let lets_go = match stepped {
                Ok(step @ (Step::Rests | Step::Ended)) => {
                    self.rested(run_id, matches!(step, Step::Ended));
                    (backoff, failures) = (Backoff::new(), 0);
                    self.lets_go(run_id).await
                }
                Ok(Step::Busy) => {
                    failures = 0;
                    self.rest(backoff.next()).await;
                    false
                }
                Ok(Step::Kept { why, due }) => self.kept(run_id, why, due, learned).await,
                Err(RuntimeError::Stopped) => return false,
                Err(why @ RuntimeError::Refused(_)) => {
                    self.trouble(run_id, why, true);
                    self.parks(run_id, |_| false)
                }
                Err(why) => {
                    // An append whose answer was lost may be in the log, and
                    // nothing it makes the node owe was done.
                    self.owes(run_id, true);
                    failures += 1;
                    if failures >= TOLD_AFTER {
                        self.trouble(run_id, why, false);
                    }
                    self.rest(backoff.next()).await;
                    false
                }
            };
            if lets_go {
                return true;
            }
        }
        false
    }

    /// A run's turn to be worked on, or `None` once a shutdown began.
    async fn turn(&self) -> Option<Option<SemaphorePermit<'_>>> {
        let Some(turns) = &self.turns else {
            return Some(None);
        };
        tokio::select! {
            biased;
            () = self.closing.cancelled() => None,
            turn = turns.acquire() => Some(turn.ok()),
        }
    }

    /// Waits, but not past the start of a shutdown.
    pub async fn rest(&self, wait: Duration) {
        tokio::select! {
            () = self.closing.cancelled() => {}
            () = tokio::time::sleep(wait) => {}
        }
    }

    async fn step(self: &Arc<Self>, run_id: &Id) -> Result<Step, RuntimeError> {
        // Work that waited out its bound ends before anyone takes it up.
        let look = self.node.settle(run_id, &self.stop).await?;
        self.serve_owed(run_id).await?;
        let ran = self.executor.run(run_id).await?;
        let keeps = |why| {
            let due = look.due_in_ms.map(|ms| u64::try_from(ms).unwrap_or(0));
            let due = due.map(Duration::from_millis);
            Ok(Step::Kept { why, due })
        };
        match ran.status {
            // Not started, maybe by a node that is at it, or deleted: once
            // it starts, the watch hears of it.
            RunOutcome::Idle if ran.head == 0 => {
                self.owes(run_id, false);
                Ok(Step::Rests)
            }
            RunOutcome::Done(_) => Ok(Step::Ended),
            // Whoever holds it takes its inputs, but for one that came as it
            // let go. A holder that is gone leaves the run abandoned, which
            // the watch hears of.
            RunOutcome::Busy if self.mailbox.awaits(run_id) || self.has_input(run_id).await? => {
                Ok(Step::Busy)
            }
            RunOutcome::Busy => {
                self.owes(run_id, false);
                Ok(Step::Rests)
            }
            RunOutcome::Idle => Ok(Step::Rests),
            RunOutcome::Lost => {
                let why = format!("run {run_id} was lost to its lease or its log store");
                Err(RuntimeError::Store(why))
            }
            RunOutcome::Unresolved { director } => keeps(RuntimeError::Unresolved {
                run_id: run_id.clone(),
                director,
                waited: None,
            }),
            RunOutcome::Refused(why) => keeps(RuntimeError::Refused(why)),
        }
    }

    /// Does what a run left behind is owed. Whoever holds a run does so
    /// itself, and knows its timers better; should it let go before it did,
    /// the next step does.
    async fn serve_owed(self: &Arc<Self>, run_id: &Id) -> Result<(), RuntimeError> {
        let holder = self.stores.lease.holder(run_id).await?;
        if holder.is_some_and(|holder| holder.executor_id != self.name) {
            self.owes(run_id, true);
            return Ok(());
        }
        // Taken before it is done, so one that comes meanwhile is kept. An
        // input may bring a run here before the watch hears it was left, and
        // once taken up it is not listed as left any more.
        if !self.owes(run_id, false) && !self.is_abandoned(run_id).await? {
            return Ok(());
        }
        self.serve(run_id).await
    }

    /// Notes whether a run being driven is owed something, and answers
    /// whether it was.
    fn owes(&self, run_id: &Id, now: bool) -> bool {
        let mut driven = lock(&self.driven);
        let active = driven.active.get_mut(run_id);
        active.is_some_and(|active| std::mem::replace(&mut active.owed, now))
    }

    /// Does what the run's log says is owed: starts its children, queues
    /// its timers, tells its parent of its end.
    pub async fn serve(self: &Arc<Self>, run_id: &Id) -> Result<(), RuntimeError> {
        let children = match self.node.serve_duties(run_id, None, &self.stop).await {
            Ok(served) => {
                self.go_on_with(run_id, &served).await?;
                let first = served.not_started.first();
                first.map_or(Ok(()), |(child, why)| {
                    Err(format!("child {child} of run {run_id}: {why:?}"))
                })
            }
            // No repeat gives the child its id.
            Err(NodeError::ChildTaken(why)) => Err(why.to_string()),
            Err(error) => return Err(error.into()),
        };
        let children =
            children.map_err(|why| RuntimeError::Refused(Failure::new("child-not-started", why)));
        if let Some(active) = lock(&self.driven).active.get_mut(run_id) {
            active.children = Some(children);
        }
        Ok(())
    }

    /// Goes on with the runs that were started or given an input for what
    /// `run_id` is owed.
    async fn go_on_with(
        self: &Arc<Self>,
        run_id: &Id,
        served: &Served,
    ) -> Result<(), RuntimeError> {
        for start in &served.duties.start {
            let child = &start.run_id;
            let never = served.not_started.iter().any(|(id, _)| id == child);
            // Another node was at it, and may have failed since.
            if !never && self.stores.log.head(child).await? == 0 {
                let why = format!("child {child} of run {run_id} has not started yet");
                return Err(RuntimeError::Store(why));
            }
            self.retry(child);
        }
        for push in &served.duties.push {
            if push.not_before.is_none() && self.is_news(push) {
                self.retry(&push.run_id);
            }
        }
        Ok(())
    }

    /// Whether a run is to be gone on with for an input it is owed: once, or
    /// one that nobody here can take would be tried without end.
    fn is_news(&self, push: &PushDuty) -> bool {
        let mut driven = lock(&self.driven);
        let trouble = driven.troubles.get_mut(&push.run_id);
        trouble.is_none_or(|trouble| trouble.given.insert(push.input.input_id().clone()))
    }

    pub async fn has_input(&self, run_id: &Id) -> Result<bool, RuntimeError> {
        let only = WaitingRequest::only(run_id.clone());
        Ok(!self.stores.inbox.waiting(only).await?.is_empty())
    }

    /// Whether nobody holds a run, and nobody is to take it up again.
    pub async fn is_at_rest(&self, run_id: &Id) -> Result<bool, RuntimeError> {
        Ok(!self.is_driven(run_id)?
            && !self.has_input(run_id).await?
            && self.holder(run_id).await?.is_none()
            && !self.is_abandoned(run_id).await?)
    }

    pub async fn holder(&self, run_id: &Id) -> Result<Option<Holder>, RuntimeError> {
        Ok(self.stores.lease.holder(run_id).await?)
    }

    /// How long a run has had work that nobody took, when it has.
    pub async fn unheld_for(&self, run_id: &Id) -> Result<Option<Duration>, RuntimeError> {
        let only = WaitingRequest::only(run_id.clone());
        let left = self.stores.lease.abandoned(only.clone()).await?;
        let left = left.into_iter().map(|run| run.waited_ms);
        let waiting = self.stores.inbox.waiting(only).await?;
        let waited = left.chain(waiting.into_iter().map(|run| run.waited_ms));
        let longest = waited.max().map(|ms| u64::try_from(ms).unwrap_or(0));
        Ok(longest.map(Duration::from_millis))
    }

    pub async fn is_abandoned(&self, run_id: &Id) -> Result<bool, RuntimeError> {
        let only = WaitingRequest::only(run_id.clone());
        Ok(!self.stores.lease.abandoned(only).await?.is_empty())
    }

    /// The run went as far as it goes: whatever kept it is over, but for a
    /// child that never starts, which it may wait for without end.
    fn rested(&self, run_id: &Id, ended: bool) {
        let childless = {
            let mut driven = lock(&self.driven);
            let Driven { active, troubles } = &mut *driven;
            let children = active.get_mut(run_id).and_then(|run| run.children.take());
            let childless = troubles
                .get_mut(run_id)
                .filter(|known| known.why.code() == Some("child-not-started"));
            match (children, childless) {
                (Some(Err(why)), _) if !ended => Some(why),
                // Not looked at again, so it still is.
                (None, Some(known)) if !ended => {
                    known.stands = true;
                    None
                }
                _ => {
                    troubles.remove(run_id);
                    None
                }
            }
        };
        if let Some(why) = childless {
            self.trouble(run_id, why, false);
        }
        if ended {
            // Nothing sent to it is heard of any more.
            self.mailbox.forget(run_id);
            self.held.forget(run_id);
        }
    }

    /// Lets go of a run at rest, or answers that something came for it while
    /// it was driven that its last step may not have seen.
    async fn lets_go(&self, run_id: &Id) -> bool {
        loop {
            {
                let mut driven = lock(&self.driven);
                let Some(active) = driven.active.get_mut(run_id) else {
                    return true;
                };
                if active.owed {
                    return false;
                }
                if !std::mem::take(&mut active.again) {
                    driven.active.remove(run_id);
                    return true;
                }
            }
            // A store that does not answer is met again by the next step.
            if self.has_input(run_id).await.unwrap_or(true) {
                return false;
            }
            if self.is_abandoned(run_id).await.unwrap_or(true) {
                self.owes(run_id, true);
                return false;
            }
        }
    }

    /// Lets go of a run in trouble, unless a caller did something about it,
    /// or `mended` finds it over, since its last step looked.
    fn parks(&self, run_id: &Id, mended: impl FnOnce(&Active) -> bool) -> bool {
        let mut driven = lock(&self.driven);
        let Driven { active, troubles } = &mut *driven;
        let Some(run) = active.get_mut(run_id) else {
            return true;
        };
        if !std::mem::take(&mut run.again) && !mended(run) {
            active.remove(run_id);
            return true;
        }
        if let Some(trouble) = troubles.get_mut(run_id) {
            (trouble.stands, trouble.parked) = (false, false);
        }
        false
    }

    /// Leaves a run to a runtime that can go on with it, and answers whether
    /// it let go of it: not while the node is to end it after `due`.
    async fn kept(
        &self,
        run_id: &Id,
        why: RuntimeError,
        due: Option<Duration>,
        learned: u64,
    ) -> bool {
        // Maybe held since the step looked: whoever holds one looks for the
        // runs parked before that.
        let is_held = |_: &Active| self.held.directors.learned() != learned;
        self.trouble(run_id, why, true);
        let Some(due) = due else {
            return self.parks(run_id, is_held);
        };
        let woken = {
            let driven = lock(&self.driven);
            driven.active.get(run_id).map(|run| run.woken.clone())
        };
        if let Some(woken) = woken {
            tokio::select! {
                () = woken.notified() => {}
                // Not at once: another may hold the run it is to end.
                () = self.rest(due.max(BACKOFF)) => {}
            }
        }
        false
    }

    /// Notes what keeps a run from going on, telling whoever listens unless
    /// it was told the same before. They hear of it before a waiting caller
    /// can.
    fn trouble(&self, run_id: &Id, why: RuntimeError, parked: bool) {
        let known = lock(&self.driven)
            .troubles
            .get(run_id)
            .is_some_and(|known| known.is(&why));
        if !known {
            self.tell(Some(run_id), &why);
        }
        {
            let troubles = &mut lock(&self.driven).troubles;
            let known = troubles.remove(run_id);
            let trouble = Trouble {
                why,
                stands: true,
                parked,
                looked: None,
                given: known.map(|known| known.given).unwrap_or_default(),
            };
            troubles.insert(run_id.clone(), trouble);
        }
        self.moved(run_id);
    }

    /// Nobody holds the runtime any more: what goes on is stopped in the
    /// background.
    pub fn abandon(self: &Arc<Self>) {
        // At once, should the tokio runtime end before the task runs.
        self.closing.cancel();
        if let Some(handle) = self.on.get() {
            let inner = self.clone();
            handle.spawn(async move { inner.close(Duration::ZERO).await });
        }
    }

    /// A caller asks for a run: whatever kept it is tried again.
    pub fn opened(self: &Arc<Self>, run_id: &Id, state: &RunState) {
        if lock(&self.driven).troubles.contains_key(run_id) {
            self.retry(run_id);
        } else if !self.taken_up.is_cancelled() {
            // Its turn would come, but maybe after thousands of others.
            self.take_up(run_id, state);
        }
    }

    /// Lets the runs under way go on until each waits, for as long as the
    /// builder said, and then closes.
    pub async fn shut_down(&self) {
        self.close(self.drain).await;
    }

    /// Begins nothing new, and after `drain` stops every run where it is and
    /// gives its lease back.
    async fn close(&self, drain: Duration) {
        {
            let _driven = lock(&self.driven);
            self.closing.cancel();
        }
        let _ = tokio::time::timeout(drain, self.drained()).await;
        self.executor.stop().await;
        // Then what each still owes others, which another try would redo.
        let _ = tokio::time::timeout(GRACE, self.drained()).await;
        self.stop.cancel();
        self.drained().await;
    }

    async fn drained(&self) {
        loop {
            let idle = self.idle.notified();
            if lock(&self.driven).active.is_empty() {
                return;
            }
            idle.await;
        }
    }

    /// What is held in memory of the runs, for a test to see it go.
    #[cfg(test)]
    pub fn remembers(&self) -> [usize; 3] {
        let driven = lock(&self.driven);
        [
            driven.active.len(),
            driven.troubles.len(),
            self.mailbox.len(),
        ]
    }
}
