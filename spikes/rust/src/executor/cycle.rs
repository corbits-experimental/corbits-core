//! One `run` of one run (§5.1): open it, decide what is owed, recover what
//! was in flight, then decide on each outcome and input until it ends or
//! waits.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::task::JoinSet;
use tokio::time::{interval_at, Instant, Interval};
use tokio_util::sync::CancellationToken;

use super::batch::Batch;
use super::call::{self, aborted, interrupted, prepare, Answered, Prepared};
use super::{Executor, ExecutorError, RunOutcome, RunResult};
use crate::director::{Cause, Command, Director, DirectorError};
use crate::event::input::RefusedInput;
use crate::event::kind::{classify, KindOf};
use crate::event::{
    Answer, Call, Decision, Event, Failure, Id, Input, InputId, Issued, NewEvent, NewInput,
    Outcome, Payload,
};
use crate::ports::driven::PortContext;
use crate::ports::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, PortError, PullRequest,
    ReadRequest, ReleaseRequest, RenewRequest, RenewResult,
};
use crate::state::reduce;
use crate::state::views::RunState;
use crate::transition::validate_transition;

/// The most inputs pulled at once, and how long a pull waits while calls
/// are in flight.
const PULL_MAX: u64 = 32;
const PULL_WAIT_MS: u64 = 30_000;

/// Why a cycle stopped before its run was done or idle.
enum Halt {
    /// A renewal or an append was refused: the run is another holder's now,
    /// so it is not released.
    Lost,
    /// The executor was stopped: the run is released unfinished.
    Stopped,
    Port(PortError),
}

impl From<PortError> for Halt {
    fn from(error: PortError) -> Self {
        Halt::Port(error)
    }
}

/// A port's answer to the call made for an intent.
struct Settled {
    intent_id: Id,
    answered: Answered,
}

/// What decides a run no director this executor holds resolves: one that
/// has ended, or one a sole executor fails. It is never asked to decide.
struct Unresolved(String);

impl Director for Unresolved {
    fn director_ref(&self) -> &str {
        &self.0
    }

    fn hash(&self) -> &'static str {
        ""
    }

    fn decide(&self, _state: &RunState, _cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        Err(DirectorError::Threw(format!(
            "no version of director {} is held here",
            self.0
        )))
    }
}

pub(super) struct Cycle<'a> {
    executor: &'a Executor,
    run_id: Id,
    director: Arc<dyn Director>,
    lease: u64,
    state: RunState,
    /// A changed director, recorded with the next decision.
    resolve: bool,
    /// What each intent in flight sends its port.
    prepared: HashMap<Id, Prepared>,
    calls: JoinSet<Settled>,
    aborts: HashMap<Id, CancellationToken>,
    renewal: Interval,
    /// A store answered an append `owed`: the node still owes its duties,
    /// so the run is released unfinished (§5.1).
    owed: bool,
}

impl<'a> Cycle<'a> {
    pub async fn open(executor: &'a Executor, run_id: Id) -> Result<RunResult, ExecutorError> {
        let options = &executor.options;
        let read = ReadRequest {
            run_id: run_id.clone(),
            from_seq: None,
            limit: None,
        };
        let mut state = RunState::default();
        let mut prepared = HashMap::new();
        for event in options.log_store.read(read).await? {
            fold_prepared(executor, &mut state, &mut prepared, &event);
        }
        let result = |status| {
            Ok(RunResult {
                status,
                head: state.head,
            })
        };
        if state.head == 0 {
            return result(RunOutcome::Idle);
        }
        let reference = state.status.director_ref.clone().unwrap_or_default();
        let hash = (state.status.director_hash.as_deref()).or(state.status.start_hash.as_deref());
        let resolved = options.directors.resolve(&reference, hash);
        let fail = resolved.is_none()
            && !state.is_terminal()
            && options.fail_unresolved
            && !options.directors.holds(&reference);
        if resolved.is_none() && !fail && !state.is_terminal() {
            return result(RunOutcome::Unresolved);
        }
        let acquire = AcquireRequest {
            run_id: run_id.clone(),
            executor_id: options.executor_id.clone(),
            ttl_ms: options.lease_ttl_ms,
        };
        let lease = match options.lease.acquire(acquire).await? {
            AcquireResult::Acquired { lease, .. } => lease,
            AcquireResult::Held { .. } | AcquireResult::Retired { .. } => {
                return result(RunOutcome::Busy)
            }
        };
        let (director, resolve) = match resolved {
            Some(director) => {
                let current = state.status.director_hash.as_deref();
                let changed = current.is_some_and(|current| current != director.hash());
                (director, changed)
            }
            // A sole executor's failure is the run's first decision only on
            // a log that is `run.started` alone.
            None => (
                Arc::new(Unresolved(reference)) as Arc<dyn Director>,
                state.head == 1,
            ),
        };
        let half = Duration::from_millis(options.lease_ttl_ms) / 2;
        let mut cycle = Cycle {
            executor,
            run_id,
            director,
            lease,
            state,
            resolve,
            prepared,
            calls: JoinSet::new(),
            aborts: HashMap::new(),
            renewal: interval_at(Instant::now() + half, half),
            owed: false,
        };
        let driven = cycle.drive(fail).await;
        cycle.halt_calls();
        let head = cycle.state.head;
        let status = match driven {
            Ok(status) => status,
            Err(Halt::Lost) => RunOutcome::Lost,
            Err(Halt::Stopped) => {
                cycle.release(true).await;
                RunOutcome::Lost
            }
            Err(Halt::Port(error)) => {
                cycle.release(true).await;
                return Err(error.into());
            }
        };
        if status != RunOutcome::Lost {
            cycle.release(cycle.owed).await;
        }
        Ok(RunResult { status, head })
    }

    /// Steps 4 to 7 of §5.1, once the lease is held.
    async fn drive(&mut self, fail: bool) -> Result<RunOutcome, Halt> {
        self.fence().await?;
        let started_id =
            (self.state.status.started_id.clone()).expect("a run's log holds run.started");
        if fail {
            let events = self.batch(|batch| batch.unresolved(&started_id));
            self.append(events).await?;
        }
        // A log that is only `run.started` has nothing in flight, so
        // recovering first is step 5 and 6 in either order, and recovers
        // only what was in flight when the run was opened.
        self.recover().await?;
        if self.state.head == 1 {
            self.resolve = true;
            let at = (self.state.status.started_at.clone()).expect("a run's log holds run.started");
            let events = self.batch(|batch| batch.build(None, &Cause::Started { at }, &started_id));
            self.append(events).await?;
        }
        let halt = self.executor.halt.clone();
        let inbox = self.executor.options.inbox.clone();
        loop {
            let ended = self.state.is_terminal();
            let waiting = !self.calls.is_empty();
            if ended && !waiting {
                self.refuse_queued().await?;
                return Ok(RunOutcome::Done);
            }
            let pull = PullRequest {
                run_id: self.run_id.clone(),
                max: PULL_MAX,
                wait_ms: waiting.then_some(PULL_WAIT_MS),
            };
            tokio::select! {
                biased;
                () = halt.cancelled() => return Err(Halt::Stopped),
                _ = self.renewal.tick() => self.renew().await?,
                Some(joined) = self.calls.join_next(), if waiting => {
                    let settled = joined.expect("a call's task does not panic");
                    self.settle(settled).await?;
                }
                inputs = inbox.pull(pull), if !ended => {
                    let inputs = inputs?;
                    if inputs.is_empty() && self.calls.is_empty() {
                        return Ok(RunOutcome::Idle);
                    }
                    self.take(inputs).await?;
                }
            }
        }
    }

    /// The fencing append (§2.2), then whatever was appended before it.
    async fn fence(&mut self) -> Result<(), Halt> {
        let log_store = &self.executor.options.log_store;
        let fence = AppendRequest {
            run_id: self.run_id.clone(),
            expected_seq: None,
            lease: self.lease,
            events: Vec::new(),
        };
        if let AppendResult::Err(_) = log_store.append(fence).await? {
            return Err(Halt::Lost);
        }
        let read = ReadRequest {
            run_id: self.run_id.clone(),
            from_seq: Some(self.state.head + 1),
            limit: None,
        };
        for event in log_store.read(read).await? {
            self.fold(&event);
        }
        Ok(())
    }

    async fn renew(&self) -> Result<(), Halt> {
        let options = &self.executor.options;
        let renew = RenewRequest {
            run_id: self.run_id.clone(),
            lease: self.lease,
            ttl_ms: options.lease_ttl_ms,
        };
        match options.lease.renew(renew).await? {
            RenewResult::Renewed { .. } => Ok(()),
            RenewResult::Lost { .. } => Err(Halt::Lost),
        }
    }

    async fn release(&self, unfinished: bool) {
        let release = ReleaseRequest {
            run_id: self.run_id.clone(),
            lease: self.lease,
            unfinished,
        };
        // A release the store cannot confirm leaves the lease to run out, which
        // hands the run on as surely.
        let _ = self.executor.options.lease.release(release).await;
    }

    /// Every intent in flight gets an outcome, one at a time in log order,
    /// each appended and decided on before the next: called again when its
    /// op is idempotent, `interrupted` otherwise. Once the run has ended an
    /// intent is `aborted` without a call, but for the stop of a sidecar
    /// (§3.5, §5.1 step 6).
    async fn recover(&mut self) -> Result<(), Halt> {
        for event in self.state.in_flight.clone() {
            let Payload::Intent(intent) = &event.payload else {
                continue;
            };
            let stop = matches!(intent.call, Call::Kernel(Issued::IsolationStop(_)));
            let idempotent = match &intent.call {
                Call::Kernel(issued) => issued.op().idempotent(),
                Call::Module { .. } => false,
            };
            let answered = if self.state.is_terminal() && !stop {
                aborted().into()
            } else if idempotent {
                self.call_now(&event).await?
            } else {
                interrupted(&intent.call.name()).into()
            };
            let intent_id = intent.intent_id.clone();
            self.settle(Settled {
                intent_id,
                answered,
            })
            .await?;
        }
        Ok(())
    }

    /// Calls the port for `event` and waits for its answer, renewing the
    /// lease meanwhile. A halt aborts the call's signal and does not wait
    /// for it to answer.
    async fn call_now(&mut self, event: &Event) -> Result<Answered, Halt> {
        let halt = self.executor.halt.clone();
        let signal = halt.child_token();
        let call = self.call(event, signal.clone());
        tokio::pin!(call);
        loop {
            tokio::select! {
                biased;
                () = halt.cancelled() => return Err(Halt::Stopped),
                answered = &mut call => return Ok(answered),
                _ = self.renewal.tick() => {
                    if let Err(lost) = self.renew().await {
                        signal.cancel();
                        return Err(lost);
                    }
                }
            }
        }
    }

    /// Records a call's outcome and, while the run is live, decides on it.
    async fn settle(&mut self, settled: Settled) -> Result<(), Halt> {
        let Settled {
            intent_id,
            answered,
        } = settled;
        self.aborts.remove(&intent_id);
        if let Some((hash, envelope)) = answered.envelope {
            let mut envelopes = (self.executor.envelopes.lock()).expect("never poisoned");
            envelopes.insert(hash, envelope);
        }
        let (intent_event, intent) =
            (self.state.in_flight_intent(&intent_id)).expect("a call answers an intent in flight");
        let outcome = Outcome {
            intent_id,
            op: intent.call.name(),
            answer: Answer::Kernel(answered.result),
        };
        let intent_event = intent_event.clone();
        let event = self
            .stamp()
            .event(Payload::Outcome(outcome), Some(intent_event.id.clone()));
        if self.state.is_terminal() {
            return self.append(vec![event]).await;
        }
        let cause = Cause::Outcome {
            event: Box::new(self.as_logged(event.clone())),
            intent: Box::new(intent_event),
        };
        let cause_id = event.id.clone();
        let events = self.batch(|batch| batch.build(Some(event), &cause, &cause_id));
        self.append(events).await
    }

    /// Appends each input once, deciding on those the run can take and
    /// recording the rest `input.refused`, and acks each once appended. An
    /// input already in the log is a redelivery, and a timer's firing the
    /// run no longer waits on was queued before the run let go of its
    /// timer: each is acked with nothing recorded, even once the run has
    /// ended (§3.2, §3.6).
    async fn take(&mut self, inputs: Vec<NewInput>) -> Result<(), Halt> {
        for input in inputs {
            let input_id = input.input_id().clone();
            if !self.state.input_ids.has(&input_id) && !self.stale_firing(&input) {
                let events = match self.admit(&input) {
                    Ok(event) => {
                        let logged = self.as_logged(event.clone());
                        let handed = Event {
                            seq: logged.seq,
                            event: NewEvent {
                                payload: without_sigs(&logged.payload),
                                ..event.clone()
                            },
                        };
                        let cause = Cause::Input {
                            event: Box::new(handed),
                        };
                        self.batch(|batch| batch.build(Some(event), &cause, &logged.id))
                    }
                    Err(failure) => vec![self.refused(&input, failure)],
                };
                self.append(events).await?;
            }
            self.ack(input_id).await?;
        }
        Ok(())
    }

    /// Whether the input is a timer's firing the run no longer waits on: its
    /// timer is not held unfired, or the run has ended.
    fn stale_firing(&self, input: &NewInput) -> bool {
        if input.kind() != "input.timer" {
            return false;
        }
        let timer_id = input.data().get("timerId").and_then(Value::as_str);
        self.state.is_terminal()
            || timer_id
                .and_then(|id| self.state.timer(id))
                .is_none_or(|timer| timer.fired)
    }

    /// The input as the event the run takes, or the first refusal of §3.6's
    /// order: the run has ended, an `input.refused` pushed, a module input
    /// of a module the director does not carry, its shape, then the
    /// transition rules, which alone name the rule broken.
    fn admit(&self, input: &NewInput) -> Result<NewEvent, Failure> {
        let kind = input.kind();
        if self.state.is_terminal() {
            return Err(Failure::new(
                "run-ended",
                format!("run {} has ended", self.run_id),
            ));
        }
        if kind == "input.refused" {
            return Err(Failure::new(
                "invalid-request",
                "input.refused is the executor's to record, never pushed",
            ));
        }
        // A director here carries no modules, so any module's input is
        // one it does not declare.
        if let KindOf::Module { module, .. } = classify(kind) {
            return Err(Failure::new(
                "unknown-module",
                format!(
                    "director {} carries no module {module}",
                    self.director.director_ref()
                ),
            ));
        }
        let payload = (input.payload())
            .map_err(|error| Failure::new("invalid-request", error.to_string()))?;
        let event = self.stamp().event(payload, None);
        validate_transition(&self.state, &self.as_logged(event.clone()))
            .map_err(|refusal| refusal.failure())?;
        Ok(event)
    }

    /// The `input.refused` recorded in place of an input the run cannot
    /// take.
    fn refused(&self, input: &NewInput, failure: Failure) -> NewEvent {
        let refused = RefusedInput {
            input_id: input.input_id().clone(),
            kind: input.kind().to_string(),
            code: failure.code.unwrap_or_default(),
            rule: failure.rule,
            message: failure.message,
        };
        self.stamp()
            .event(Payload::Input(Input::Refused(refused)), None)
    }

    /// Once the run has ended, every input still queued is recorded
    /// `input.refused` and acked (§3.5).
    async fn refuse_queued(&mut self) -> Result<(), Halt> {
        loop {
            let pull = PullRequest {
                run_id: self.run_id.clone(),
                max: PULL_MAX,
                wait_ms: None,
            };
            let inputs = self.executor.options.inbox.pull(pull).await?;
            if inputs.is_empty() {
                return Ok(());
            }
            self.take(inputs).await?;
        }
    }

    async fn ack(&self, input_id: InputId) -> Result<(), Halt> {
        let ack = AckRequest {
            run_id: self.run_id.clone(),
            input_ids: vec![input_id],
        };
        Ok(self.executor.options.inbox.ack(ack).await?)
    }

    /// The events `build` makes of a batch begun on the run's state; once
    /// one records the director, the change is recorded.
    fn batch(&mut self, build: impl FnOnce(Batch<'_>) -> Vec<NewEvent>) -> Vec<NewEvent> {
        let stamp = self.stamp();
        let batch = Batch {
            stamp: &stamp,
            director: self.director.as_ref(),
            state: self.state.clone(),
            resolve: self.resolve,
            events: Vec::new(),
        };
        let events = build(batch);
        let resolved = (events.iter())
            .any(|e| matches!(e.payload, Payload::Decision(Decision::DirectorResolved(_))));
        self.resolve &= !resolved;
        events
    }

    /// Appends one batch atomically, folds it, and calls the ports its
    /// intents ask in log order. A batch that ends the run aborts the calls
    /// in flight, and its own intents decided before the end are recorded
    /// aborted, never called; the stops of sidecars after the end are
    /// called (§3.1).
    async fn append(&mut self, events: Vec<NewEvent>) -> Result<(), Halt> {
        let request = AppendRequest {
            run_id: self.run_id.clone(),
            expected_seq: Some(self.state.head),
            lease: self.lease,
            events: events.clone(),
        };
        match self.executor.options.log_store.append(request).await? {
            AppendResult::Ok { owed, .. } => self.owed |= owed,
            AppendResult::Err(_) => return Err(Halt::Lost),
        }
        let live = !self.state.is_terminal();
        let mut intents = Vec::new();
        for event in events {
            let logged = self.as_logged(event);
            let issued_live = !self.state.is_terminal();
            self.fold(&logged);
            if let Payload::Intent(_) = logged.payload {
                intents.push((logged, issued_live));
            }
        }
        let ended = live && self.state.is_terminal();
        if ended {
            for abort in self.aborts.values() {
                abort.cancel();
            }
        }
        for (event, issued_live) in intents {
            if ended && issued_live {
                self.abandon(&event);
            } else {
                self.dispatch(&event);
            }
        }
        Ok(())
    }

    fn fold(&mut self, event: &Event) {
        fold_prepared(self.executor, &mut self.state, &mut self.prepared, event);
    }

    /// The call of the port an intent asks, as a future the cycle can own.
    fn call(
        &self,
        event: &Event,
        signal: CancellationToken,
    ) -> impl Future<Output = Answered> + Send + 'static {
        let Payload::Intent(intent) = &event.payload else {
            unreachable!("only an intent is called");
        };
        let prepared = (self.prepared.get(&intent.intent_id).cloned())
            .expect("every intent in flight is prepared");
        let context = PortContext {
            run_id: self.run_id.clone(),
            intent_id: intent.intent_id.clone(),
            director_ref: self.state.status.director_ref.clone().unwrap_or_default(),
            principal: self.state.status.principal.clone(),
            labels: self.state.status.labels.clone(),
        };
        let ports = self.executor.options.driven.clone();
        async move { call::call(&ports, prepared, context, signal).await }
    }

    /// Calls the port an intent asks, as a task the cycle awaits.
    fn dispatch(&mut self, event: &Event) {
        let Payload::Intent(intent) = &event.payload else {
            return;
        };
        let signal = self.executor.halt.child_token();
        self.aborts.insert(intent.intent_id.clone(), signal.clone());
        let call = self.call(event, signal);
        let intent_id = intent.intent_id.clone();
        self.calls.spawn(async move {
            let answered = call.await;
            Settled {
                intent_id,
                answered,
            }
        });
    }

    /// Records an intent `aborted` without calling its port.
    fn abandon(&mut self, event: &Event) {
        let Payload::Intent(intent) = &event.payload else {
            return;
        };
        let intent_id = intent.intent_id.clone();
        self.calls.spawn(async move {
            Settled {
                intent_id,
                answered: aborted().into(),
            }
        });
    }

    /// Aborts every call in flight without waiting for it: an answer that
    /// comes after is dropped, the intent left in flight for the next
    /// holder to recover (§5.1, `stop()`).
    fn halt_calls(&mut self) {
        for abort in self.aborts.values() {
            abort.cancel();
        }
        self.calls.detach_all();
    }

    fn stamp(&self) -> super::Stamp<'a> {
        self.executor.stamp(&self.run_id, self.lease)
    }

    /// `event` as the log will hold it, at the seq after the head.
    fn as_logged(&self, event: NewEvent) -> Event {
        Event {
            seq: self.state.head + 1,
            event,
        }
    }
}

fn without_sigs(payload: &Payload) -> Payload {
    match payload {
        Payload::Input(input) => Payload::Input(input.without_sigs()),
        other => other.clone(),
    }
}

/// Folds an event, keeping what each intent in flight sends its port.
fn fold_prepared(
    executor: &Executor,
    state: &mut RunState,
    prepared: &mut HashMap<Id, Prepared>,
    event: &Event,
) {
    reduce(state, event);
    match &event.payload {
        Payload::Intent(intent) => {
            let envelopes = (executor.envelopes.lock()).expect("never poisoned");
            let input = prepare(state, &intent.call, &envelopes);
            prepared.insert(intent.intent_id.clone(), input);
        }
        Payload::Outcome(outcome) => {
            prepared.remove(&outcome.intent_id);
        }
        _ => {}
    }
}
