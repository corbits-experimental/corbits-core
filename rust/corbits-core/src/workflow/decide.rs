//! One decision of a workflow, in the order the format writes it: what the
//! cause means for the steps, then what the function does next, or what is
//! undone once it is over.

use super::book::Book;
use super::carried::Carried;
use super::changed::Changed;
use super::end::stopped;
use super::format::Held;
use super::host::About;
use super::keeper::Kept;
use super::known::Known;
use super::replay::{from_the_start, go_on, Came, Running};
use super::{Flow, Workflow};
use crate::director::{Cause, Command, DirectorError};
use crate::event::classed::Received;
use crate::event::{Id, Input};
use crate::misfit::{Misfit, Problem, Why};
use crate::parked::parked_gates;
use crate::refs::json_ref;
use crate::state::{RunState, RunStatus};

/// The `settledSeq` of the last step the function was handed before this
/// decision: one of a run not parked was handed all that settled.
fn seen_by_function(book: &Book<'_>, is_parked: bool) -> u64 {
    if !is_parked {
        return book.known.last_settled(&book.state);
    }
    let parked = book.known.held.parked.as_ref();
    parked.map_or(0, |parked| parked.seen)
}

/// Whether a parked run's function is tried again: its gate is approved, or
/// other code has taken the run.
fn is_tried(book: &Book<'_>, gate: &Id) -> bool {
    let is_approval = matches!(book.cause.input(), Some(Received::Kernel(Input::Answer(answered)))
        if answered.gate_id == *gate && answered.answer.is_approved());
    let parked = book.known.held.parked.as_ref();
    let parked = parked.map(|parked| parked.director_hash.as_str());
    is_approval || parked != book.state.status.director_hash.as_deref()
}

/// What is left of a decision for the next one.
enum Next {
    /// The function where it stands, or nothing of it where it is over.
    GoesOn(Option<Running>),
    /// The run ended, or waits at a gate for other code.
    Stops,
}

impl Workflow {
    /// Runs the function on, or from its start where none was kept.
    fn run_on(
        &self,
        book: &mut Book<'_>,
        seen: u64,
        kept: Option<Running>,
    ) -> Result<Came, Changed> {
        // A function is held against its steps, so it is not run where one
        // cannot be read, nor handed an output that is there no more.
        if let Some(unread) = book.known.missing() {
            return Err(Problem::new(Why::Unread, unread).into());
        }
        if let Some(running) = kept {
            return go_on(book, running);
        }
        let run_id = book.state.status.run_id.as_deref().unwrap_or_default();
        let about = About {
            run_id: run_id.into(),
            carried: book.carried.clone(),
        };
        let log = book.known.records();
        let running = Running::new(about, log, &book.state, |host, state| {
            (self.parts.function)(Flow(host), state)
        });
        from_the_start(book, running, seen)
    }

    /// Goes on with the function, or parks the run where it no longer fits
    /// its log.
    fn go_on(&self, book: &mut Book<'_>, seen: u64, kept: Option<Running>) -> Next {
        match self.run_on(book, seen, kept) {
            Ok(Came::Waits(running)) => Next::GoesOn(Some(running)),
            Ok(Came::Ended(Ok(output), by)) => {
                for step in book.known.open() {
                    book.let_go(&step, by.as_ref(), None);
                }
                let output = Some(json_ref(&output));
                book.commands.push(Command::Complete { output });
                Next::Stops
            }
            Ok(Came::Ended(Err(why), by)) => {
                book.end_with(why, None, by.as_ref());
                book.unwind();
                Next::GoesOn(None)
            }
            Err(changed) => {
                book.park(&changed.problem, seen);
                Next::Stops
            }
        }
    }

    fn decide_on(&self, book: &mut Book<'_>, kept: Option<Running>) -> Next {
        if matches!(book.cause.input(), Some(Received::Kernel(Input::Cancel(_)))) {
            for step in book.known.open() {
                book.stop(&step, None);
            }
            return Next::Stops;
        }
        let gate = book.known.held.parked_at(&book.state);
        // Another director, such as a document, may have left the run parked,
        // at a gate whose answers mean nothing to a function, and which nobody
        // else clears.
        let ids = parked_gates(&book.state).map(|open| open.gate.gate_id.clone());
        let mut others: Vec<Id> = ids.filter(|id| Some(id) != gate.as_ref()).collect();
        let gates: Vec<Id> = gate.iter().chain(&others).cloned().collect();
        let seen = seen_by_function(book, gate.is_some());
        book.note_origin(gates.first());
        let stopped = stopped(book.cause, &gates);
        if let Some(stopped) = stopped.filter(|_| !book.is_ended()) {
            others.clear();
            for gate in gates {
                book.unpark(gate);
            }
            book.take_stop(stopped);
        }
        book.hear();
        if book.is_ended() {
            book.hear_stopped();
        }
        for other in others {
            book.unpark(other);
        }
        if book.is_ended() {
            book.unwind();
            return Next::GoesOn(None);
        }
        // It is run at every cause, though nothing may be new to it: code
        // that no longer fits is then seen at the first cause it hears.
        if let Some(gate) = gate {
            if !is_tried(book, &gate) {
                return Next::Stops;
            }
            book.unpark(gate);
        }
        self.go_on(book, seen, kept)
    }

    pub(super) fn decided(
        &self,
        state: &RunState,
        cause: &Cause,
    ) -> Result<Vec<Command>, DirectorError> {
        let (known, function) = match self.keeper.take(state) {
            Some(kept) => (kept.known, kept.function),
            None => (Known::of(state)?, None),
        };
        let mut book = Book::new(state, known, cause, Carried::by(&self.parts, state));
        let next = self.decide_on(&mut book, function);
        let (commands, mut known, left) = book.finish(state);
        known.is_new = false;
        let is_over = matches!(
            commands.last(),
            Some(Command::Complete { .. } | Command::Fail { .. })
        );
        if let (Next::GoesOn(function), false, Some(run_id)) =
            (next, is_over, state.status.run_id.clone())
        {
            let kept = Kept {
                known,
                left,
                function,
            };
            self.keeper.put(run_id, kept);
        }
        Ok(commands)
    }

    /// Whether this workflow could go on with the run whose state is `state`,
    /// such as one of a log saved from production: hold the runs under way
    /// against new code before it is deployed.
    ///
    /// A run that has ended, or whose function has, fits any: nothing of it
    /// is run again. So does one that nobody has decided on yet.
    ///
    /// ```
    /// use corbits_core::testing::TestRun;
    /// use corbits_core::workflow::Why;
    /// use corbits_core::{Failure, Flow, SignalName, Workflow};
    ///
    /// const PAID: SignalName<u32> = SignalName::new("paid");
    /// const SHIPPED: SignalName<u32> = SignalName::new("shipped");
    ///
    /// async fn order(flow: Flow, (): ()) -> Result<u32, Failure> {
    ///     flow.signal(PAID).await
    /// }
    /// async fn changed(flow: Flow, (): ()) -> Result<u32, Failure> {
    ///     flow.signal(SHIPPED).await
    /// }
    ///
    /// let order = Workflow::new("shop/order", "1", order);
    /// let run = TestRun::start(order.clone(), ());
    /// assert_eq!(order.fits(run.state()), Ok(()));
    ///
    /// let changed = Workflow::new("shop/order", "2", changed);
    /// let misfit = changed.fits(run.state()).unwrap_err();
    /// let problem = misfit.problem().expect("it was read");
    /// assert_eq!(problem.why, Why::Begins);
    /// assert_eq!(problem.step.as_deref(), Some("shipped"));
    /// ```
    ///
    /// # Errors
    ///
    /// What differs, in words and as the run's log would say it.
    pub fn fits(&self, state: &RunState) -> Result<(), Misfit> {
        let is_begun = state.status.director_hash.is_some();
        if !is_begun || state.status.status != RunStatus::Running {
            return Ok(());
        }
        Held::of_a_workflow(state).map_err(Misfit::Unread)?;
        let at = state.status.started_at.clone();
        let cause = Cause::Started {
            at: at.unwrap_or_else(|| crate::time::iso_ms(0)),
        };
        let known = Known::of(state).map_err(Misfit::Unread)?;
        let mut book = Book::new(state, known, &cause, Carried::whole(&self.parts));
        if book.is_ended() {
            return Ok(());
        }
        let is_parked = book.known.held.parked_at(state).is_some();
        let seen = seen_by_function(&book, is_parked);
        // What it would write is written to the book alone.
        self.run_on(&mut book, seen, None)?;
        Ok(())
    }
}
