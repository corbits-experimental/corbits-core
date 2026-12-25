//! Running a workflow's function against its log. The function is run from
//! its start and handed the log's settled steps one at a time, in the order
//! they settled, so whatever races it holds are won by who won them then.
//! Until it has been handed all it had been before, what it does is held
//! against the log and written nowhere; from there on it is new. One that was
//! [kept](super::keeper) goes on from where it stood.
//!
//! What must stay so:
//!
//! - The function is polled until it waits, then given one answer, then
//!   polled again. What it begins or lets go in between followed from that
//!   one answer, live and replayed alike.
//! - A step whose answer was there already is given it when its turn comes,
//!   not when it began: one let go in the same decision takes nothing.
//! - A function kept and one run from the start write the same. The
//!   function's own wakers are called with nothing locked, for they may poll
//!   or drop a step at once.

use std::future::{ready, Future};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;

use tokio::runtime::Handle;

use super::book::Book;
use super::changed::{check, Changed};
use super::end::own;
use super::gave::Gave;
use super::host::{About, Host, Stand};
use super::known::Records;
use super::spot::{Spot, Watched};
use crate::event::{Failure, Id};
use crate::guard::caught;
use crate::misfit::{Problem, Why};
use crate::state::views::StepPhase;
use crate::state::RunState;

/// The function as it runs.
pub(super) type Body = Pin<Box<dyn Future<Output = Gave> + Send>>;

/// How often a function may wake itself before it waits for a step.
const MOST_WAKES: usize = 10_000;

const NOT_A_STEP: &str = "the workflow awaits something that is not its flow's, such as a timer of tokio's, a request, a channel or a lock: the log cannot answer it. Await flow.sleep(..), or do it in a tool and await flow.call(..)";

/// Runs what the workflow's author wrote. A panic is an error of its own.
fn run_theirs<T>(code: impl FnOnce() -> T) -> Result<T, Failure> {
    caught(code).map_err(|panicked| Failure::new("threw", format!("the workflow {panicked}")))
}

/// The function where it stands, and what tells whether it waits for its
/// steps alone.
pub(super) struct Running {
    body: Option<Body>,
    host: Host,
    root: Watched,
    /// The step it was last handed, which whatever it lets go now lost to.
    by: Option<Id>,
    /// The tokio runtime it was begun in, where there was one.
    runtime: Option<Handle>,
}

impl Running {
    /// The function at its start.
    pub fn new(
        about: About,
        log: Arc<Records>,
        state: &RunState,
        make: impl FnOnce(Host, &RunState) -> Body,
    ) -> Self {
        let host = Host::new(about, log);
        // What makes the future is the author's code as much as the future
        // is.
        let body = run_theirs(|| make(host.clone(), state));
        let body = body.unwrap_or_else(|why| Box::pin(ready(Err(why))));
        Self {
            // A task of tokio's may only do so much before it must yield,
            // which here would look like a wait for something else.
            body: Some(Box::pin(tokio::task::unconstrained(body))),
            host,
            root: Spot::root(),
            by: None,
            runtime: Handle::try_current().ok(),
        }
    }

    /// Runs the function to its next wait, or to its end.
    fn poll(&mut self) -> Option<Gave> {
        let mut is_foreign = true;
        for _ in 0..MOST_WAKES {
            let body = self.body.as_mut()?;
            let polled = self.root.run(self.host.awaited(), |cx| {
                run_theirs(|| body.as_mut().poll(cx))
            });
            if let Poll::Ready(ended) = polled.unwrap_or_else(|why| Poll::Ready(Err(why))) {
                self.over();
                return Some(ended);
            }
            if !self.root.is_woken() {
                // A future that keeps the function's waker is no step.
                is_foreign = self.root.is_kept() || self.host.awaited().has_strangers();
                break;
            }
        }
        let (waits, is_nested) = self.host.waits();
        if waits && (is_nested || !is_foreign) {
            return None;
        }
        self.over();
        Some(Err(Failure::new("not-a-step", NOT_A_STEP)))
    }

    /// Drops what is left of the function, and with it lets go of its steps.
    /// Its guards run as in the function itself, whichever thread drops it:
    /// one that asks for a step is given none, and one that spawns a task
    /// has the runtime for it. Two that panicked would end the process.
    fn over(&mut self) {
        let Some(body) = self.body.take() else {
            return;
        };
        self.host.closing();
        let runtime = self.runtime.take();
        let dropped = || {
            let _in = runtime.as_ref().map(Handle::enter);
            drop(body);
        };
        // A panic of theirs is nobody's to hear.
        let _ = self.root.run(self.host.awaited(), |_| caught(dropped));
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.over();
    }
}

/// How far the function came.
pub(super) enum Came {
    /// It waits for more.
    Waits(Running),
    /// It ended so, having been handed this step last.
    Ended(Gave, Option<Id>),
}

/// Runs the function from its start as far as the log and this decision go.
/// `seen` is the `settledSeq` of the last step it was handed in an earlier
/// decision.
pub(super) fn from_the_start(
    book: &mut Book<'_>,
    running: Running,
    seen: u64,
) -> Result<Came, Changed> {
    let steps = book.state.steps.values();
    let mut settled: Vec<(u64, Id)> = steps
        .filter(|step| matches!(step.phase, StepPhase::Completed | StepPhase::Failed))
        .filter(|step| book.known.is_own(&step.step_id))
        .map(|step| (step.settled_seq.unwrap_or_default(), step.step_id.clone()))
        .collect();
    settled.sort_unstable_by(|a, b| b.cmp(a));
    let is_live = book.known.begun.is_empty();
    if is_live {
        running.host.is_past_log();
    }
    let replay = Replay {
        heard: book.settled.len(),
        is_live,
        book,
        running,
        seen,
        settled,
    };
    replay.run()
}

/// Runs a function on that was kept as the last decision left it.
pub(super) fn go_on(book: &mut Book<'_>, running: Running) -> Result<Came, Changed> {
    let mut replay = Replay {
        book,
        running,
        seen: 0,
        settled: Vec::new(),
        heard: 0,
        is_live: true,
    };
    if replay.hand_over()? {
        replay.run()
    } else {
        Ok(Came::Waits(replay.running))
    }
}

struct Replay<'r, 'a> {
    book: &'r mut Book<'a>,
    running: Running,
    seen: u64,
    /// The steps that had settled when this decision ran the function, and
    /// are still to be handed over, the last first. Those that settle as it
    /// runs follow.
    settled: Vec<(u64, Id)>,
    /// How many of those that settled in this decision were handed over.
    heard: usize,
    /// What the function does now is new, and not done again.
    is_live: bool,
}

impl Replay<'_, '_> {
    fn run(mut self) -> Result<Came, Changed> {
        loop {
            let ended = self.running.poll();
            if ended.is_some() && !self.is_live {
                let (why, step) = (Why::Ends, None);
                return Err(Problem { why, step }.into());
            }
            let why = ended.as_ref().and_then(|ended| ended.as_ref().err());
            let why = why.cloned().map(own);
            self.write(why.as_ref().and_then(Failure::code))?;
            if let Some(ended) = ended {
                return Ok(Came::Ended(ended, self.running.by.take()));
            }
            if !self.hand_over()? {
                return Ok(Came::Waits(self.running));
            }
        }
    }

    /// What the function did since it last waited: what it let go, then what
    /// it began. Written when it is new, else held against the log.
    /// `stopping` is the code it failed with, where it did.
    fn write(&mut self, stopping: Option<&str>) -> Result<(), Changed> {
        let host = self.running.host.clone();
        for step in host.take_let_go() {
            if !self.book.is_open(&step) {
                continue;
            }
            if !self.is_live {
                return Err(Changed::new(Why::LetsGo, &step));
            }
            self.book.let_go(&step, self.running.by.as_ref(), stopping);
        }
        for (step, record) in host.take_began() {
            let has_undo = if self.is_live {
                self.book.begin_own(&step, (*record).clone());
                record.undo.is_some()
            } else if let Some(held) = self.book.known.record(&step) {
                check(&step, held, &record.what)?;
                held.undo.is_some()
            } else {
                // The first of the log's that the function did not begin.
                let mut begun = self.book.known.begun.iter();
                let instead = begun.find(|held| host.stand(held) == Stand::Unknown);
                return Err(Changed::begins(&step, instead));
            };
            if has_undo {
                host.has_undo(&step);
            }
        }
        Ok(())
    }

    /// Hands the function the step that settled next, by the log's own order.
    /// `false` where there is none.
    fn hand_over(&mut self) -> Result<bool, Changed> {
        while let Some(step) = self.next_settled()? {
            match self.running.host.stand(&step) {
                Stand::Unknown => return Err(Changed::new(Why::Gone, &step)),
                // It has settled since.
                Stand::LetGo => {}
                Stand::Waited => {
                    if let Some(gave) = self.book.answer(&step) {
                        if let Some(caller) = self.running.host.hand(&step, gave) {
                            caller.wake();
                        }
                        self.running.by = Some(step);
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }

    /// The step that settled next: of those that had when this decision ran
    /// the function, and then of those that settled in it.
    fn next_settled(&mut self) -> Result<Option<Id>, Changed> {
        let old = self.settled.pop();
        if !self.is_live && old.as_ref().is_none_or(|(seq, _)| *seq > self.seen) {
            self.go_live()?;
        }
        if let Some((_, step)) = old {
            return Ok(Some(step));
        }
        while self.heard == self.book.settled.len() {
            if !self.book.settle_ready() {
                return Ok(None);
            }
        }
        self.heard += 1;
        Ok(self.book.settled.get(self.heard - 1).cloned())
    }

    /// The function stands where it stood: from here on what it does is new.
    /// It has begun every step the log holds, and waits for none let go.
    fn go_live(&mut self) -> Result<(), Changed> {
        for step in &self.book.known.begun {
            let stand = self.running.host.stand(step);
            if stand == Stand::Unknown {
                return Err(Changed::new(Why::Gone, step));
            }
            let phase = self.book.state.step_phase(step);
            if phase == Some(StepPhase::Cancelled) && stand != Stand::LetGo {
                return Err(Changed::new(Why::Waits, step));
            }
        }
        self.is_live = true;
        self.running.host.is_past_log();
        Ok(())
    }
}
