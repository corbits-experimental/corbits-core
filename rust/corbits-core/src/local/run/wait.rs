//! Waiting for a run: looking at it whenever it may stand otherwise, and
//! following its events.

use std::collections::{HashSet, VecDeque};
use std::time::Duration;

use tokio::sync::broadcast::Receiver;
use tokio::time::Instant;

use super::Run;
use crate::event::{Event, Id};
use crate::in_words::shows;
use crate::local::drive::{Backoff, Inner, TOLD_AFTER};
use crate::local::RuntimeError;
use crate::report::RunReport;
use crate::state::{RunState, RunStatus};

/// What a waiting caller saw of a run and of those it started.
pub(super) struct Seen {
    pub(super) report: RunReport,
    /// That of the run first.
    pub(super) states: Vec<RunState>,
    pub(super) tree: HashSet<Id>,
    /// The heads of their logs, all together.
    pub(super) heads: u64,
    /// Some of them are driven here, so when they come to rest is heard of.
    pub(super) is_driven: bool,
    /// One of them that has work and is in no worker's hands, and its
    /// director: looked for by a caller who drives no run.
    pub(super) unheld: Option<Unheld>,
}

/// A run with work that nobody has in hand.
pub(super) struct Unheld {
    run_id: Id,
    director: String,
    /// No worker has ever had it.
    is_new: bool,
}

impl Unheld {
    /// The run of `state`, when it has work and nobody holds it.
    pub(super) async fn seen(
        inner: &Inner,
        run_id: Id,
        state: &RunState,
        has_input: bool,
    ) -> Result<Option<Self>, RuntimeError> {
        if state.is_terminal() {
            return Ok(None);
        }
        let is_new = is_untaken(state);
        let has_work = is_new
            || has_input
            || (!state.in_flight.is_empty() && inner.is_abandoned(&run_id).await?);
        if !has_work || inner.holder(&run_id).await?.is_some() {
            return Ok(None);
        }
        let director = state.status.director_ref.as_ref();
        Ok(Some(Self {
            run_id,
            director: director.map(ToString::to_string).unwrap_or_default(),
            is_new,
        }))
    }

    /// What a caller hears who `waited` for a worker in vain.
    fn given_up(&self, waited: Duration) -> RuntimeError {
        let (run_id, director) = (self.run_id.clone(), self.director.clone());
        if self.is_new {
            RuntimeError::Unresolved {
                run_id,
                director,
                waited: Some(waited),
            }
        } else {
            RuntimeError::Unheld {
                run_id,
                director,
                waited,
            }
        }
    }
}

/// How often a run that another process may drive is looked at, at first.
pub(super) const POLL: Duration = Duration::from_millis(50);
const SLOWEST_POLL: Duration = Duration::from_secs(5);
/// How long a caller who drives no run waits for a worker to take what waits
/// for one: as long as a lease lasts, after which another takes up what one
/// left.
const UNHELD: Duration = Duration::from_secs(30);
/// How many events are read ahead of whoever follows a run.
pub(super) const READ_AHEAD: u64 = 500;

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
pub(super) struct Patience {
    backoff: Backoff,
    failures: u32,
}

impl Patience {
    pub(super) fn new() -> Self {
        Self {
            backoff: Backoff::new(),
            failures: 0,
        }
    }

    /// Waits before another try, or gives up with `why`.
    pub(super) async fn after(
        &mut self,
        inner: &Inner,
        why: RuntimeError,
    ) -> Result<(), RuntimeError> {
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
pub(super) struct Watcher<'a> {
    run: &'a Run,
    /// What was seen last, and whoever tells of a move since.
    pub(super) last: Option<(Seen, Receiver<Id>)>,
    pub(super) patience: Patience,
    /// What it waits for may come of another process while a run of the tree
    /// is driven here: one that holds a run for the moment, or a child of it.
    pub(super) looks_again: bool,
    poll: Duration,
    heads: u64,
    /// Since when a run has had work, and no worker went on with any of them.
    unheld: Option<Instant>,
}

impl<'a> Watcher<'a> {
    pub(super) fn new(run: &'a Run) -> Self {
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
    pub(super) async fn look(&mut self) -> Result<&Seen, RuntimeError> {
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
                    return Err(unheld.given_up(waited));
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
    pub(super) run: Run,
    pub(super) after: u64,
    pub(super) next: VecDeque<Event>,
    /// The run ended, and all it wrote was read.
    pub(super) is_over: bool,
    pub(super) patience: Patience,
    pub(super) poll: Duration,
}

shows!(Follow { run, after });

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

/// Whether no worker has ever had the run of this state.
fn is_untaken(state: &RunState) -> bool {
    state.status.status == RunStatus::Running && state.status.director_hash.is_none()
}
