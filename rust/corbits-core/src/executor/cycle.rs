//! One `run` of one run once it is fenced (§5.1): decide what is owed,
//! recover what was in flight, then decide on each outcome and input until
//! the run ends or waits.

use std::future::{poll_fn, Future};
use std::num::NonZeroU64;
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::task::{JoinError, JoinSet};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::batch::{Batch, Draft, Envelope, Ready, Rejection};
use super::call::{self, aborted, asked, interrupted, unrecordable, Callers};
use super::guard::{brief, caught};
use super::lease::HeldLease;
use super::{ExecutorError, RunOutcome};
use crate::cancelled::unless_cancelled;
use crate::child::is_unrecorded;
use crate::director::{decided, Cause, Command, Director, DirectorError};
use crate::event::classed::{InputEvent, IntentEvent, OutcomeEvent};
use crate::event::{Call, Event, Failure, Id, Input, InputId, Issued, NewInput, Payload};
use crate::fnv::fnv1a64;
use crate::modules::Module;
use crate::ports::{AckRequest, AppendRequest, AppendResult, PullRequest};
use crate::state::views::{SidecarStatus, SidecarView};
use crate::state::RunState;

/// The most inputs pulled at once, and how long a pull waits while calls
/// are in flight.
const PULL_MAX: NonZeroU64 = NonZeroU64::new(32).unwrap();
const PULL_WAIT_MS: u64 = 30_000;
/// How long until a pull that failed while calls are in flight, or an input
/// whose spilled values could not be read, is tried again.
const PULL_RETRY: Duration = Duration::from_secs(1);

type Step = Option<RunOutcome>;
type Taken<T> = Result<T, ExecutorError>;

/// An intent and what its port answered.
struct Settled {
    intent: Event,
    outcome: Draft,
}

/// What became of the inputs of one pull.
struct Recorded {
    /// Those that are done with: in the log, or never to be.
    acked: Vec<InputId>,
    /// The next one's values could not be read, and it stays queued.
    unread: bool,
}

pub(super) struct Cycle<'a> {
    envelope: Envelope<'a>,
    director: Option<Arc<dyn Director>>,
    lease: &'a HeldLease,
    state: Arc<RunState>,
    calls: JoinSet<Settled>,
    /// Since when nothing has moved the run, while it lingers.
    rests_since: Option<Instant>,
    /// Aborts the calls in flight: the lease's halt, or the run's end.
    abort: CancellationToken,
    /// Aborts the stops of sidecars, which outlive the run's end: the
    /// lease's halt, or a cycle that failed.
    abort_stops: CancellationToken,
    /// A store answered an append `owed`: the node still owes its duties,
    /// so the run is released unfinished (§5.1).
    owed: bool,
}

fn is_stop(intent: &Event) -> bool {
    matches!(asked(intent).call, Call::Kernel(Issued::IsolationStop(_)))
}

/// The cause's event as a director sees it: a signature is the log's.
pub(super) fn unsigned(mut event: Event) -> Event {
    match &mut event.event.payload {
        Payload::Input(input) => input.strip_sigs(),
        Payload::ModuleInput(input) => input.sigs = None,
        _ => {}
    }
    event
}

/// The `director.resolved` of a director and the modules it declares.
pub(super) fn resolved(reference: &str, hash: &str, modules: &[Arc<dyn Module>]) -> Draft {
    let declared = |module: &Arc<dyn Module>| {
        let spec = module.spec();
        json!({ "name": spec.name(), "version": spec.version() })
    };
    let mut data = json!({ "directorRef": reference, "directorHash": hash });
    if !modules.is_empty() {
        data["modules"] = modules.iter().map(declared).collect();
    }
    Draft::new("director.resolved", data)
}

fn failed(error: &Failure, cause_id: &Id) -> Draft {
    let error = Failure {
        message: brief(&error.message),
        ..error.clone()
    };
    Draft::new("run.failed", json!({ "error": error })).caused_by(cause_id)
}

/// Adds what `director` decided on the event `cause_id`, or the failure of
/// it. What is wrong of a decision on a cancel is answered, for the log says
/// it nowhere: the run ends as cancelled whatever its director makes of it,
/// and only what it appends is taken (§3.6).
pub(super) fn conclude(
    batch: &mut Batch,
    director: &dyn Director,
    cancel: bool,
    cause_id: &Id,
    answer: Result<Vec<Command>, Failure>,
) -> Taken<Option<Failure>> {
    let wrong = match answer {
        Err(failure) => Some(failure),
        Ok(mut commands) => {
            if cancel {
                commands.retain(Command::appends);
            }
            batch.apply(director, &commands, cause_id)?
        }
    };
    if cancel {
        batch.must(Draft::new("run.cancelled", json!({})).caused_by(cause_id))?;
        return Ok(wrong);
    }
    if let Some(failure) = wrong {
        batch.must(failed(&failure, cause_id))?;
    }
    Ok(None)
}

/// Adds the stop of each live sidecar of a run that ended (§3.1).
pub(super) fn stop_sidecars(batch: &mut Batch) -> Taken<()> {
    if !batch.state().is_terminal() {
        return Ok(());
    }
    let live =
        (batch.state().isolation.iter()).filter(|sidecar| sidecar.status == SidecarStatus::Live);
    let stop = |sidecar: &SidecarView| {
        let data = json!({
            "intentId": format!("stop-{}", fnv1a64(&sidecar.sidecar_id)),
            "input": { "sidecarId": sidecar.sidecar_id },
        });
        Draft::new("intent.isolation.stop", data)
    };
    let stops: Vec<Draft> = live.map(stop).collect();
    for stop in stops {
        batch.must(stop)?;
    }
    Ok(())
}

/// Whether the cause is a cancel of the run.
pub(super) fn is_cancel(cause: &Cause) -> bool {
    matches!(cause, Cause::Input { event }
        if matches!(event.payload, Payload::Input(Input::Cancel(_))))
}

impl<'a> Cycle<'a> {
    pub fn new(
        envelope: Envelope<'a>,
        director: Option<Arc<dyn Director>>,
        lease: &'a HeldLease,
        state: Arc<RunState>,
    ) -> Self {
        Self {
            envelope,
            director,
            abort: lease.halt.child_token(),
            abort_stops: lease.halt.child_token(),
            lease,
            state,
            calls: JoinSet::new(),
            rests_since: None,
            owed: false,
        }
    }

    /// The state the run was left in, and whether its node owes it duties.
    pub fn finish(self) -> (Arc<RunState>, bool) {
        (self.state, self.owed)
    }

    pub async fn run(&mut self) -> Taken<RunOutcome> {
        let ran = self.drive().await;
        self.abort.cancel();
        self.abort_stops.cancel();
        // The lease is let go only once no call of its own is running, so a
        // cycle that failed waits for its aborted calls to say so. A halted
        // one waits for nothing: its answers are dropped, and the intents
        // left in flight for the next holder to recover.
        while !self.halted() {
            tokio::select! {
                biased;
                () = self.lease.halt.cancelled() => {}
                joined = self.calls.join_next() => if joined.is_none() {
                    break;
                },
            }
        }
        self.calls.detach_all();
        ran
    }

    fn halted(&self) -> bool {
        self.lease.halted()
    }

    async fn drive(&mut self) -> Taken<RunOutcome> {
        let in_flight = self.state.in_flight.iter();
        let in_flight = in_flight.map(|intent| intent.to_event()).collect();
        if !self.open().await? || !self.recover(in_flight).await? {
            return Ok(RunOutcome::Lost);
        }
        loop {
            if let Some(outcome) = self.step().await? {
                return Ok(outcome);
            }
        }
    }

    /// Decides on `run.started` alone in the log, or fails a run whose
    /// director is held at no version.
    async fn open(&mut self) -> Taken<bool> {
        let owed = self.state.head == 1 || self.director.is_none();
        let status = &self.state.status;
        let started = status.started_id.clone().zip(status.started_at.clone());
        let Some((started_id, at)) = started.filter(|_| owed && !self.state.is_terminal()) else {
            return Ok(true);
        };
        let mut batch = Batch::new(&self.state, &self.envelope);
        self.decide(&mut batch, &Cause::Started { at }, &started_id)?;
        let ready = batch.ready();
        self.commit(ready).await
    }

    /// Every intent that was in flight gets an outcome, one at a time in
    /// log order, each appended and decided on before the next: called
    /// again when its op is idempotent, `interrupted` otherwise. Once the
    /// run has ended an intent is `aborted` without a call, but for the
    /// stop of a sidecar (§3.5, §5.1 step 6).
    async fn recover(&mut self, in_flight: Vec<Event>) -> Taken<bool> {
        for intent in in_flight {
            if self.halted() {
                return Ok(false);
            }
            let ended = self.state.is_terminal();
            let outcome = if ended && !is_stop(&intent) {
                aborted(&intent)
            } else if self.callers().idempotent(&asked(&intent).call) {
                let call = self.call(&intent, &self.state);
                // The call first: one that honours its signal says so.
                tokio::select! {
                    biased;
                    outcome = call => outcome,
                    () = self.lease.halt.cancelled() => return Ok(false),
                }
            } else {
                interrupted(&intent)
            };
            if !self.settle(Settled { intent, outcome }).await? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// One step: an outcome that waits to be recorded, then the inputs.
    async fn step(&mut self) -> Taken<Step> {
        if self.halted() {
            return Ok(Some(RunOutcome::Lost));
        }
        if let Some(joined) = self.calls.try_join_next() {
            return self.joined(joined).await;
        }
        let waiting = !self.calls.is_empty();
        if waiting && self.state.is_terminal() {
            return match unless_cancelled(&self.lease.halt, self.calls.join_next()).await {
                None => Ok(Some(RunOutcome::Lost)),
                Some(Some(joined)) => self.joined(joined).await,
                Some(None) => Ok(None),
            };
        }
        self.inputs(waiting).await
    }

    async fn joined(&mut self, joined: Result<Settled, JoinError>) -> Taken<Step> {
        let settled = joined.map_err(ExecutorError::CallFailed)?;
        let kept = self.settle(settled).await?;
        Ok((!kept).then_some(RunOutcome::Lost))
    }

    /// How many milliseconds the next pull of a run at rest waits: what is
    /// left of the linger, at most half the lease's time, so an inbox that
    /// carries one call at a time still lets the lease be renewed.
    fn linger(&mut self) -> u64 {
        let options = &self.envelope.executor.options;
        if options.linger.is_zero() || self.state.is_terminal() {
            return 0;
        }
        let since = *self.rests_since.get_or_insert_with(Instant::now);
        let left = options.linger.saturating_sub(since.elapsed());
        u64::try_from(left.min(options.lease_ttl / 2).as_millis()).unwrap_or(u64::MAX)
    }

    async fn inputs(&mut self, waiting: bool) -> Taken<Step> {
        let wait_ms = if waiting { PULL_WAIT_MS } else { self.linger() };
        let inbox = self.envelope.executor.options.inbox.clone();
        let request = PullRequest {
            run_id: self.envelope.run_id.clone(),
            max: PULL_MAX,
            wait_ms: (wait_ms > 0).then_some(wait_ms),
            max_bytes: None,
        };
        let pull = async {
            match inbox.pull(request).await {
                Err(_) if waiting => {
                    tokio::time::sleep(PULL_RETRY).await;
                    Ok(Vec::new())
                }
                pulled => pulled,
            }
        };
        let inputs = tokio::select! {
            biased;
            () = self.lease.halt.cancelled() => return Ok(Some(RunOutcome::Lost)),
            Some(joined) = self.calls.join_next(), if waiting => return self.joined(joined).await,
            inputs = pull => inputs?,
        };
        let moved = waiting || !inputs.is_empty();
        if moved {
            self.rests_since = None;
        }
        let Some(recorded) = self.record(inputs).await? else {
            return Ok(Some(RunOutcome::Lost));
        };
        if !self.ack(recorded.acked).await? {
            return Ok(Some(RunOutcome::Lost));
        }
        if recorded.unread {
            return tokio::select! {
                biased;
                () = self.lease.halt.cancelled() => Ok(Some(RunOutcome::Lost)),
                Some(joined) = self.calls.join_next() => self.joined(joined).await,
                () = tokio::time::sleep(PULL_RETRY) => Ok(None),
            };
        }
        let status = if self.state.is_terminal() {
            RunOutcome::Done(self.state.status.status)
        } else {
            RunOutcome::Idle
        };
        Ok((!moved && wait_ms == 0).then_some(status))
    }

    /// Records these inputs one by one, or answers `None` when the run is no
    /// longer this executor's.
    async fn record(&mut self, inputs: Vec<NewInput>) -> Taken<Option<Recorded>> {
        let mut acked = Vec::new();
        for input in inputs {
            // One already in the log is a redelivery, and a timer's firing
            // the run no longer waits on was queued before the run let go
            // of its timer: neither is recorded (§3.2, §3.6).
            if !is_unrecorded(&self.state, &input) {
                let filled = unless_cancelled(&self.lease.halt, self.fill(&input)).await;
                let Some(filled) = filled else {
                    return Ok(None);
                };
                let filled = match filled {
                    Ok(filled) => filled,
                    // As a pull that fails: the calls in flight are still
                    // recorded, and the input stays queued.
                    Err(_) if !self.calls.is_empty() => {
                        let unread = true;
                        return Ok(Some(Recorded { acked, unread }));
                    }
                    Err(error) => return Err(error),
                };
                if !self.take(&input, &filled).await? {
                    return Ok(None);
                }
            }
            acked.push(input.input_id().clone());
        }
        let unread = false;
        Ok(Some(Recorded { acked, unread }))
    }

    async fn fill(&self, input: &NewInput) -> Taken<Value> {
        let Envelope {
            executor, run_id, ..
        } = &self.envelope;
        executor.filled_input(run_id, input).await
    }

    /// Appends an input, deciding on one the run can take and recording any
    /// other `input.refused` (§3.6).
    async fn take(&mut self, input: &NewInput, filled: &Value) -> Taken<bool> {
        let mut batch = Batch::new(&self.state, &self.envelope);
        if let Some(event) = batch.stage_input(input, filled)? {
            let id = event.id.clone();
            let event = InputEvent::new(unsigned(event)).expect("staged as an input");
            let cause = Cause::Input {
                event: Box::new(event),
            };
            self.decide(&mut batch, &cause, &id)?;
        }
        let ready = batch.ready();
        self.commit(ready).await
    }

    async fn ack(&self, input_ids: Vec<InputId>) -> Taken<bool> {
        if input_ids.is_empty() {
            return Ok(true);
        }
        let ack = AckRequest::new(self.envelope.run_id.clone(), input_ids);
        let acked = self.envelope.executor.options.inbox.ack(ack);
        let Some(acked) = unless_cancelled(&self.lease.halt, acked).await else {
            return Ok(false);
        };
        acked?;
        Ok(true)
    }

    /// Records a call's outcome and, while the run is live, decides on it.
    async fn settle(&mut self, settled: Settled) -> Taken<bool> {
        if self.halted() {
            return Ok(false);
        }
        let Settled { intent, outcome } = settled;
        let mut batch = Batch::new(&self.state, &self.envelope);
        let event = match batch.add(outcome)? {
            Ok(event) => event,
            Err(Rejection::Illegal(failure)) => {
                return Err(ExecutorError::IllegalOutcome {
                    kind: intent.payload.kind().into_owned(),
                    message: failure.message,
                });
            }
            Err(why) => batch.must(unrecordable(&intent, &why))?,
        };
        let id = event.id.clone();
        let cause = Cause::Outcome {
            event: Box::new(OutcomeEvent::new(event).expect("staged as an outcome")),
            intent: Box::new(IntentEvent::new(intent).expect("only an intent is called")),
        };
        self.decide(&mut batch, &cause, &id)?;
        let ready = batch.ready();
        self.commit(ready).await
    }

    /// Adds what the director decides on `cause` and, when that ends the
    /// run, the stop of each live sidecar (§3.1).
    fn decide(&self, batch: &mut Batch, cause: &Cause, cause_id: &Id) -> Taken<()> {
        if batch.state().is_terminal() {
            return Ok(());
        }
        self.decide_on(batch, cause, cause_id)?;
        stop_sidecars(batch)
    }

    fn decide_on(&self, batch: &mut Batch, cause: &Cause, cause_id: &Id) -> Taken<()> {
        // `decide` sees the change of director it decides under, and the
        // change stays whatever it returns (§3.1).
        if let Some(resolved) = self.resolution(batch.state()) {
            batch.must(resolved.caused_by(cause_id))?;
        }
        let Some(director) = self.director.as_deref() else {
            let reference = batch.state().status.director_ref.clone();
            let reference = reference.as_deref().unwrap_or_default();
            let message = format!("no director resolves {reference}");
            let failure = Failure::new("director-not-found", message);
            batch.must(failed(&failure, cause_id))?;
            return Ok(());
        };
        let answer = caught(|| director.decide(batch.state(), cause))
            .unwrap_or_else(|panic| Err(DirectorError::from(panic)));
        let answer = decided(director, cause, answer);
        conclude(batch, director, is_cancel(cause), cause_id, answer)?;
        Ok(())
    }

    /// The `director.resolved` owed when the one deciding is not the one
    /// the log names.
    fn resolution(&self, state: &RunState) -> Option<Draft> {
        let current = state.status.director_hash.as_deref();
        let hash = match &self.director {
            Some(director) => director.hash(),
            None => current.unwrap_or_default(),
        };
        if current == Some(hash) {
            return None;
        }
        let reference = state.status.director_ref.as_deref().unwrap_or_default();
        Some(resolved(reference, hash, &self.envelope.modules))
    }

    /// Appends one batch atomically, then calls the ports its intents ask
    /// in log order. One that ends the run aborts the calls in flight and
    /// its own, but for the stops of sidecars (§3.1). `false`: the run is
    /// no longer this executor's.
    async fn commit(&mut self, ready: Option<Ready>) -> Taken<bool> {
        let Some(Ready {
            events,
            intents,
            after,
        }) = ready
        else {
            return Ok(true);
        };
        let run_id = self.envelope.run_id.clone();
        let append = AppendRequest::new(run_id, self.envelope.lease, self.state.head, events);
        let appended = self.envelope.executor.options.log_store.append(append);
        let Some(appended) = unless_cancelled(&self.lease.halt, appended).await else {
            return Ok(false);
        };
        match appended? {
            AppendResult::Ok { owed, .. } => self.owed |= owed,
            AppendResult::Err(_) => {
                self.lease.refused();
                return Ok(false);
            }
        }
        self.state = Arc::new(after);
        if self.state.is_terminal() {
            self.abort.cancel();
        }
        for (intent, through) in intents {
            if self.halted() {
                return Ok(false);
            }
            let call = self.call(&intent, through.as_ref().unwrap_or(&self.state));
            self.dispatch(intent, call).await;
        }
        Ok(true)
    }

    fn callers(&self) -> Callers<'_> {
        let executor = self.envelope.executor;
        Callers {
            options: &executor.options,
            envelopes: &executor.envelopes,
            modules: &self.envelope.modules,
            tools: self.director.as_deref().map_or(&[], Director::tools),
        }
    }

    fn call(
        &self,
        intent: &Event,
        state: &RunState,
    ) -> impl Future<Output = Draft> + Send + 'static {
        let (made, context) = self.callers().make(intent, state);
        let signal = if is_stop(intent) {
            self.abort_stops.clone()
        } else {
            self.abort.clone()
        };
        let halt = self.lease.halt.clone();
        call::call(intent.clone(), made, context, signal, halt)
    }

    /// Starts the call of an intent, as a task the cycle awaits.
    async fn dispatch(
        &mut self,
        intent: Event,
        call: impl Future<Output = Draft> + Send + 'static,
    ) {
        let mut settled: Pin<Box<dyn Future<Output = Settled> + Send>> = Box::pin(async move {
            Settled {
                outcome: call.await,
                intent,
            }
        });
        // Polled once here, so the port is asked in log order and before
        // anything the executor does next, not whenever its task first runs.
        match poll_fn(|cx| Poll::Ready(settled.as_mut().poll(cx))).await {
            Poll::Ready(settled) => self.calls.spawn(async move { settled }),
            Poll::Pending => self.calls.spawn(settled),
        };
    }
}
