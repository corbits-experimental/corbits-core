//! One `run` of one run once it is fenced (§5.1): decide what is owed,
//! recover what was in flight, then decide on each outcome and input until
//! the run ends or waits.

use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use serde_json::json;
use tokio::task::{JoinError, JoinSet};
use tokio_util::sync::CancellationToken;

use super::batch::{Batch, Draft, Envelope, Ready, Rejection};
use super::call::{self, aborted, asked, interrupted, unrecordable, Callers};
use super::lease::HeldLease;
use super::{ExecutorError, RunOutcome};
use crate::child::is_unrecorded;
use crate::director::{Cause, Command, Director};
use crate::event::{Call, Event, Failure, Id, Input, InputId, Issued, NewInput, Payload};
use crate::fnv::fnv1a64;
use crate::modules::Module;
use crate::ports::{AckRequest, AppendRequest, AppendResult, PullRequest};
use crate::state::views::SidecarStatus;
use crate::state::RunState;

/// The most inputs pulled at once, and how long a pull waits while calls
/// are in flight.
const PULL_MAX: u64 = 32;
const PULL_WAIT_MS: u64 = 30_000;
/// How long until a pull that failed while calls are in flight is tried
/// again.
const PULL_RETRY: Duration = Duration::from_secs(1);

type Step = Option<RunOutcome>;
type Taken<T> = Result<T, ExecutorError>;

/// An intent and what its port answered.
struct Settled {
    intent: Event,
    outcome: Draft,
}

pub(super) struct Cycle<'a> {
    envelope: Envelope<'a>,
    director: Option<Arc<dyn Director>>,
    lease: Arc<HeldLease>,
    state: RunState,
    calls: JoinSet<Settled>,
    /// Aborts the calls in flight: the lease's halt, or the run's end.
    abort: CancellationToken,
    /// A store answered an append `owed`: the node still owes its duties,
    /// so the run is released unfinished (§5.1).
    owed: bool,
}

fn is_stop(intent: &Event) -> bool {
    matches!(asked(intent).call, Call::Kernel(Issued::IsolationStop(_)))
}

/// The cause's event as a director sees it: a signature is the log's.
fn unsigned(mut event: Event) -> Event {
    match &mut event.event.payload {
        Payload::Input(input) => *input = input.without_sigs(),
        Payload::ModuleInput(input) => input.sigs = None,
        _ => {}
    }
    event
}

fn appends(command: &Command) -> bool {
    match command {
        Command::Append(_) => true,
        Command::Wire(command) => command["type"] == "append",
        _ => false,
    }
}

impl<'a> Cycle<'a> {
    pub fn new(
        envelope: Envelope<'a>,
        director: Option<Arc<dyn Director>>,
        lease: Arc<HeldLease>,
        state: RunState,
    ) -> Self {
        Self {
            envelope,
            director,
            abort: lease.halt.child_token(),
            lease,
            state,
            calls: JoinSet::new(),
            owed: false,
        }
    }

    /// The state the run was left in, and whether its node owes it duties.
    pub fn finish(self) -> (RunState, bool) {
        (self.state, self.owed)
    }

    pub async fn run(&mut self) -> Taken<RunOutcome> {
        let ran = self.drive().await;
        // An answer that comes after is dropped, its intent left in flight
        // for the next holder to recover.
        self.abort.cancel();
        self.calls.detach_all();
        ran
    }

    fn halted(&self) -> bool {
        self.lease.halt.is_cancelled()
    }

    async fn drive(&mut self) -> Taken<RunOutcome> {
        let in_flight = self.state.in_flight.clone();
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
        let mut batch = Batch::new(self.state.clone(), &self.envelope);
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
            let joined = tokio::select! {
                biased;
                () = self.lease.halt.cancelled() => return Ok(Some(RunOutcome::Lost)),
                joined = self.calls.join_next() => joined,
            };
            return match joined {
                Some(joined) => self.joined(joined).await,
                None => Ok(None),
            };
        }
        self.inputs(waiting).await
    }

    async fn joined(&mut self, joined: Result<Settled, JoinError>) -> Taken<Step> {
        let settled =
            joined.map_err(|error| ExecutorError::Broken(format!("a call failed: {error}")))?;
        let kept = self.settle(settled).await?;
        Ok((!kept).then_some(RunOutcome::Lost))
    }

    async fn inputs(&mut self, waiting: bool) -> Taken<Step> {
        let inbox = self.envelope.executor.options.inbox.clone();
        let request = PullRequest {
            run_id: self.envelope.run_id.clone(),
            max: PULL_MAX,
            wait_ms: waiting.then_some(PULL_WAIT_MS),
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
        let rests = inputs.is_empty() && !waiting;
        let mut acked = Vec::new();
        for input in inputs {
            if !self.take(&input).await? {
                return Ok(Some(RunOutcome::Lost));
            }
            acked.push(input.input_id().clone());
        }
        if !self.ack(acked).await? {
            return Ok(Some(RunOutcome::Lost));
        }
        let status = if self.state.is_terminal() {
            RunOutcome::Done
        } else {
            RunOutcome::Idle
        };
        Ok(rests.then_some(status))
    }

    /// Appends an input once, deciding on one the run can take and
    /// recording the rest `input.refused`. One already in the log is a
    /// redelivery, and a timer's firing the run no longer waits on was
    /// queued before the run let go of its timer: neither is recorded
    /// (§3.2, §3.6).
    async fn take(&mut self, input: &NewInput) -> Taken<bool> {
        if is_unrecorded(&self.state, input) {
            return Ok(true);
        }
        let executor = self.envelope.executor;
        let filled = executor.filled_input(&self.envelope.run_id, input)?;
        let mut batch = Batch::new(self.state.clone(), &self.envelope);
        let staged = batch.stage_input(input, &filled);
        if let Some(event) = staged.map_err(ExecutorError::Broken)? {
            let id = event.id.clone();
            let cause = Cause::Input {
                event: Box::new(unsigned(event)),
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
        let ack = AckRequest {
            run_id: self.envelope.run_id.clone(),
            input_ids,
        };
        tokio::select! {
            biased;
            () = self.lease.halt.cancelled() => Ok(false),
            acked = self.envelope.executor.options.inbox.ack(ack) => {
                acked?;
                Ok(true)
            }
        }
    }

    /// Records a call's outcome and, while the run is live, decides on it.
    async fn settle(&mut self, settled: Settled) -> Taken<bool> {
        if self.halted() {
            return Ok(false);
        }
        let Settled { intent, outcome } = settled;
        let mut batch = Batch::new(self.state.clone(), &self.envelope);
        let event = match batch.add(outcome).map_err(ExecutorError::Broken)? {
            Ok(event) => event,
            Err(Rejection::Illegal(failure)) => {
                let kind = intent.payload.kind();
                let message = format!("the outcome of {kind} rejected: {}", failure.message);
                return Err(ExecutorError::Broken(message));
            }
            Err(why) => {
                let instead = batch.must(unrecordable(&intent, &why));
                instead.map_err(ExecutorError::Broken)?
            }
        };
        let id = event.id.clone();
        let cause = Cause::Outcome {
            event: Box::new(event),
            intent: Box::new(intent),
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
        let decided = self.decide_on(batch, cause, cause_id);
        decided.map_err(ExecutorError::Broken)?;
        if !batch.state().is_terminal() {
            return Ok(());
        }
        for sidecar in batch.state().isolation.clone() {
            if sidecar.status != SidecarStatus::Live {
                continue;
            }
            let sidecar_id = sidecar.sidecar_id;
            let data = json!({
                "intentId": format!("stop-{}", fnv1a64(&sidecar_id)),
                "input": { "sidecarId": sidecar_id },
            });
            let stop = batch.must(Draft::new("intent.isolation.stop", data));
            stop.map_err(ExecutorError::Broken)?;
        }
        Ok(())
    }

    fn decide_on(&self, batch: &mut Batch, cause: &Cause, cause_id: &Id) -> Result<(), String> {
        // `decide` sees the change of director it decides under, and the
        // change stays whatever it returns (§3.1).
        if let Some(resolved) = self.resolution(batch.state()) {
            batch.must(resolved.caused_by(cause_id))?;
        }
        let fail = |error: &Failure| {
            Draft::new("run.failed", json!({ "error": error })).caused_by(cause_id)
        };
        let Some(director) = self.director.as_deref() else {
            let reference = batch.state().status.director_ref.clone();
            let reference = reference.as_deref().unwrap_or_default();
            let message = format!("no director resolves {reference}");
            batch.must(fail(&Failure::new("director-not-found", message)))?;
            return Ok(());
        };
        let cancel = matches!(cause, Cause::Input { event }
            if matches!(event.payload, Payload::Input(Input::Cancel(_))));
        let failure = match director.decide(batch.state(), cause) {
            Err(thrown) => {
                let (reference, kind) = (director.director_ref(), cause.kind());
                let message = format!("director {reference} threw deciding {kind}: {thrown}");
                Some(Failure::new("director-error", message))
            }
            Ok(mut commands) => {
                // A cancel ends the run whatever the director makes of it:
                // only what it appends is taken (§3.6).
                if cancel {
                    commands.retain(appends);
                }
                batch.apply(director, &commands, cause_id)?
            }
        };
        if cancel {
            batch.must(Draft::new("run.cancelled", json!({})).caused_by(cause_id))?;
        } else if let Some(failure) = failure {
            batch.must(fail(&failure))?;
        }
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
        let declared = |module: &Arc<dyn Module>| json!({ "name": module.spec().name, "version": module.spec().version });
        let modules: Vec<_> = self.envelope.modules.iter().map(declared).collect();
        let mut data = json!({ "directorRef": state.status.director_ref, "directorHash": hash });
        if !modules.is_empty() {
            data["modules"] = modules.into();
        }
        Some(Draft::new("director.resolved", data))
    }

    /// Appends one batch atomically, then calls the ports its intents ask
    /// in log order. One that ends the run aborts the calls in flight and
    /// its own, but for the stops of sidecars (§3.1). `false`: the run is
    /// no longer this executor's.
    async fn commit(&mut self, ready: Ready) -> Taken<bool> {
        let Ready {
            events,
            intents,
            after,
        } = ready;
        if events.is_empty() {
            return Ok(true);
        }
        let append = AppendRequest {
            run_id: self.envelope.run_id.clone(),
            expected_seq: Some(self.state.head),
            lease: self.envelope.lease,
            events,
        };
        let appended = tokio::select! {
            biased;
            () = self.lease.halt.cancelled() => return Ok(false),
            appended = self.envelope.executor.options.log_store.append(append) => appended?,
        };
        match appended {
            AppendResult::Ok { owed, .. } => self.owed |= owed,
            AppendResult::Err(_) => {
                self.lease.refused();
                return Ok(false);
            }
        }
        self.state = after;
        if self.state.is_terminal() {
            self.abort.cancel();
        }
        for (intent, state) in intents {
            self.dispatch(intent, &state).await;
        }
        Ok(true)
    }

    fn callers(&self) -> Callers<'_> {
        let executor = self.envelope.executor;
        Callers {
            options: &executor.options,
            envelopes: &executor.envelopes,
            modules: &self.envelope.modules,
        }
    }

    fn call(
        &self,
        intent: &Event,
        state: &RunState,
    ) -> impl Future<Output = Draft> + Send + 'static {
        let (made, context) = self.callers().make(intent, state);
        let signal = if is_stop(intent) {
            self.lease.halt.clone()
        } else {
            self.abort.clone()
        };
        call::call(intent.clone(), made, context, signal)
    }

    /// Calls the port an intent asks, as a task the cycle awaits.
    async fn dispatch(&mut self, intent: Event, state: &RunState) {
        let call = self.call(&intent, state);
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
