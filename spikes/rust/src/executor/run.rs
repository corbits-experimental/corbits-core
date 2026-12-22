//! One `run` of one run (§5.1) up to its first decision: the log read and
//! made whole, its director resolved, its lease taken and fenced.

use std::sync::Arc;

use serde_json::Value;

use super::batch::{scoped, Envelope};
use super::cycle::Cycle;
use super::lease::HeldLease;
use super::{Executor, ExecutorError, RunOutcome, RunResult};
use crate::blobs::held::held_from;
use crate::blobs::spill::{absent_values, fill, AbsentValue, WrongBytes};
use crate::blobs::store::BlobStore;
use crate::director::Director;
use crate::event::decision::ValuePosition;
use crate::event::{parse_event, Event, Failure, Id, NewInput, FORMAT};
use crate::json::to_json;
use crate::modules::{reduce_with, Module};
use crate::ports::{AppendRequest, AppendResult, PortError, ReadRequest};
use crate::state::RunState;

/// A run's state as it was left, and the modules it was folded with.
#[derive(Clone, Default)]
pub(super) struct Kept {
    pub state: RunState,
    pub modules: Vec<Arc<dyn Module>>,
}

/// A run this executor may drive.
struct Resolved {
    seen: RunState,
    director: Option<Arc<dyn Director>>,
    modules: Vec<Arc<dyn Module>>,
}

/// What a cycle leaves behind.
#[derive(Default)]
struct Left {
    /// The run once it was read under the fence.
    kept: Option<Kept>,
    /// Its node still owes it duties.
    owed: bool,
}

fn result(status: RunOutcome, head: u64) -> RunResult {
    RunResult {
        status,
        head,
        refusal: None,
    }
}

fn refused(refusal: Failure, head: u64) -> RunResult {
    RunResult {
        refusal: Some(refusal),
        ..result(RunOutcome::Refused, head)
    }
}

fn same_modules(a: &[Arc<dyn Module>], b: &[Arc<dyn Module>]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| Arc::ptr_eq(a, b))
}

/// The carriers with every spilled value the run's blobs hold back in place.
fn filled(
    blobs: Option<&dyn BlobStore>,
    run_id: &str,
    carriers: Vec<Value>,
) -> Result<Vec<Value>, WrongBytes> {
    let Some(blobs) = blobs else {
        return Ok(carriers);
    };
    if carriers
        .iter()
        .all(|carrier| carrier.get("blobs").is_none())
    {
        return Ok(carriers);
    }
    let stored = |blob: &str| blobs.get(run_id, blob, None, true).map(|body| body.bytes);
    fill(&carriers, stored).map(|(filled, _)| filled)
}

impl Executor {
    fn forget(&self, run_id: &Id) {
        self.states.lock().expect("never poisoned").remove(run_id);
    }

    /// An input as the run reads it, its spilled values back in place.
    pub(super) fn filled_input(&self, run_id: &Id, input: &NewInput) -> Result<Value, PortError> {
        let blobs = self.options.blobs.as_deref();
        let mut one = filled(blobs, run_id, vec![input.as_value().clone()])
            .map_err(|error| PortError(error.to_string()))?;
        Ok(one.pop().unwrap_or_default())
    }

    async fn log(&self, run_id: &Id, from_seq: u64) -> Result<Vec<Event>, ExecutorError> {
        let read = ReadRequest {
            run_id: run_id.clone(),
            from_seq: Some(from_seq),
            limit: None,
        };
        tokio::select! {
            biased;
            () = self.halt.cancelled() => Err(ExecutorError::Stopped),
            events = self.options.log_store.read(read) => Ok(events?),
        }
    }

    /// The run's state at the log's head, from `kept` on, or why this
    /// executor cannot read it: a format it does not know, or a value the
    /// state still holds that is not where the log says (§3.7).
    async fn read(
        &self,
        run_id: &Id,
        kept: &RunState,
        modules: &[Arc<dyn Module>],
    ) -> Result<Result<RunState, Failure>, ExecutorError> {
        let mut from = kept.clone();
        let mut events = self.log(run_id, from.head + 1).await?;
        // An erasure takes values a kept state was folded with.
        let erases = |event: &Event| event.payload.kind() == "values.erased";
        if from.head > 0 && events.iter().any(erases) {
            from = RunState::default();
            events = self.log(run_id, 1).await?;
        }
        if let Some(unknown) = events.iter().find(|event| event.v != FORMAT) {
            let (seq, v) = (unknown.seq, unknown.v);
            let message = format!("seq {seq}: format {v}, and this reader reads up to {FORMAT}");
            return Ok(Err(Failure::new("unsupported-format", message)));
        }
        let broken = |error: String| ExecutorError::Broken(format!("run {run_id}: {error}"));
        let mut absent = Vec::new();
        if events.iter().any(|event| event.blobs.is_some()) {
            let stored = events.iter().map(to_json).collect();
            let values = filled(self.options.blobs.as_deref(), run_id, stored)
                .map_err(|error| broken(error.to_string()))?;
            absent = absent_values(&values);
            let parse = |value| parse_event(value).map_err(|error| broken(error.to_string()));
            events = values.into_iter().map(parse).collect::<Result<_, _>>()?;
        }
        let mut state = from.clone();
        let modules = scoped(modules);
        for event in &events {
            reduce_with(&mut state, &modules, event).map_err(broken)?;
        }
        if absent.is_empty() || state.is_terminal() {
            return Ok(Ok(state));
        }
        let absent = still_held(&events, absent, from);
        if absent.is_empty() {
            return Ok(Ok(state));
        }
        let named =
            |a: &AbsentValue| format!("seq {} {} {}", a.seq.unwrap_or_default(), a.path, a.blob);
        let named: Vec<String> = absent.iter().map(named).collect();
        let message = format!(
            "run {run_id} names values its blob store does not hold: {}",
            named.join(", ")
        );
        Ok(Err(Failure::new("blobs-absent", message)))
    }

    /// The run's state and the director that decides it, or how `run`
    /// answers without its lease.
    async fn resolve(&self, run_id: &Id) -> Result<Result<Resolved, RunResult>, ExecutorError> {
        let options = &self.options;
        let kept = {
            let states = self.states.lock().expect("never poisoned");
            states.get(run_id).cloned().unwrap_or_default()
        };
        let refuse = |refusal, head| {
            self.forget(run_id);
            Ok(Err(refused(refusal, head)))
        };
        let mut seen = match self.read(run_id, &kept.state, &kept.modules).await? {
            Ok(seen) => seen,
            Err(refusal) => return refuse(refusal, kept.state.head),
        };
        let Some(reference) = seen.status.director_ref.clone() else {
            return Ok(Err(result(RunOutcome::Idle, 0)));
        };
        let hash = (seen.status.director_hash.as_deref()).or(seen.status.start_hash.as_deref());
        let director = options.directors.resolve(&reference, hash);
        let fails = options.fail_unresolved && !options.directors.holds(&reference);
        if director.is_none() && !fails && !seen.is_terminal() {
            self.forget(run_id);
            return Ok(Err(result(RunOutcome::Unresolved, seen.head)));
        }
        let modules = director.as_ref().map(|d| d.modules()).unwrap_or_default();
        if !same_modules(&modules, &kept.modules) {
            seen = match self.read(run_id, &RunState::default(), &modules).await? {
                Ok(seen) => seen,
                Err(refusal) => return refuse(refusal, kept.state.head),
            };
        }
        if let Some(director) = &director {
            if let Some(refusal) = self.module_refusal(director.director_ref(), &modules, &seen) {
                return refuse(refusal, seen.head);
            }
        }
        Ok(Ok(Resolved {
            seen,
            director,
            modules,
        }))
    }

    /// Why this executor cannot serve the director's modules on the run.
    fn module_refusal(
        &self,
        director_ref: &str,
        modules: &[Arc<dyn Module>],
        state: &RunState,
    ) -> Option<Failure> {
        for module in modules {
            let spec = module.spec();
            let (name, version) = (&spec.name, spec.version);
            if let Some(unread) = state.modules.get(name).and_then(|held| held.unread) {
                let reads: Vec<String> = (spec.reads.iter().chain([&version]))
                    .map(ToString::to_string)
                    .collect();
                let hint = if unread < version {
                    format!("; add reads: [{unread}] to {name}")
                } else {
                    String::new()
                };
                let message = format!(
                    "director \"{director_ref}\" carries {name}@{version}, which reads {}, and the run was written under {name}@{unread}{hint}",
                    reads.join(", ")
                );
                return Some(Failure::new("module-version", message));
            }
            let missing = match self.options.modules.get(name) {
                _ if spec.ops.is_empty() => None,
                None => Some(format!("no \"{name}\" adapter was given")),
                Some(adapter) => (spec.ops.keys())
                    .find(|op| !adapter.serves(op))
                    .map(|op| format!("the \"{name}\" adapter has no {op} op")),
            };
            if let Some(missing) = missing {
                let message =
                    format!("director \"{director_ref}\" uses {name}@{version}, and {missing}");
                return Some(Failure::new("unserved-module", message));
            }
        }
        None
    }

    pub(super) async fn take(&self, run_id: &Id) -> Result<RunResult, ExecutorError> {
        let resolved = match self.resolve(run_id).await? {
            Ok(resolved) => resolved,
            Err(answer) => return Ok(answer),
        };
        let head = resolved.seen.head;
        let Some(lease) = HeldLease::take(self, run_id).await? else {
            return Ok(result(RunOutcome::Busy, head));
        };
        let mut left = Left::default();
        let ran = self.drive(run_id, resolved, &lease, &mut left).await;
        let rests = (ran.as_ref())
            .is_ok_and(|ran| matches!(ran.status, RunOutcome::Done | RunOutcome::Idle));
        lease.release(!rests || left.owed).await;
        match left.kept.filter(|kept| !kept.state.is_terminal()) {
            Some(kept) => {
                let mut states = self.states.lock().expect("never poisoned");
                states.insert(run_id.clone(), kept);
            }
            None => self.forget(run_id),
        }
        ran
    }

    /// Steps 4 to 7 of §5.1, under a lease.
    async fn drive(
        &self,
        run_id: &Id,
        resolved: Resolved,
        lease: &Arc<HeldLease>,
        left: &mut Left,
    ) -> Result<RunResult, ExecutorError> {
        let Resolved {
            seen,
            director,
            modules,
        } = resolved;
        if !self.fence(run_id, lease).await? {
            return Ok(result(RunOutcome::Lost, seen.head));
        }
        let state = match self.read(run_id, &seen, &modules).await {
            Ok(Ok(state)) => state,
            Ok(Err(refusal)) => return Ok(refused(refusal, seen.head)),
            Err(ExecutorError::Stopped) => return Ok(result(RunOutcome::Lost, seen.head)),
            Err(error) => return Err(error),
        };
        let envelope = Envelope {
            executor: self,
            run_id: run_id.clone(),
            lease: lease.lease,
            modules: modules.clone(),
        };
        let mut cycle = Cycle::new(envelope, director, lease.clone(), state);
        let ran = cycle.run().await;
        let (state, owed) = cycle.finish();
        let answer = ran.map(|status| result(status, state.head));
        left.owed = owed;
        left.kept = Some(Kept { state, modules });
        answer
    }

    /// The fencing append (§2.2): whatever was appended before it is read
    /// after it, and nothing older lands once it did.
    async fn fence(&self, run_id: &Id, lease: &HeldLease) -> Result<bool, ExecutorError> {
        let fence = AppendRequest {
            run_id: run_id.clone(),
            expected_seq: Some(0),
            lease: lease.lease,
            events: Vec::new(),
        };
        let fenced = tokio::select! {
            biased;
            () = lease.halt.cancelled() => return Ok(false),
            fenced = self.options.log_store.append(fence) => fenced?,
        };
        let fenced = matches!(fenced, AppendResult::Ok { .. });
        if !fenced {
            lease.refused();
        }
        Ok(fenced)
    }
}

/// Of the absent values, those the state after `events` still holds.
fn still_held(events: &[Event], absent: Vec<AbsentValue>, from: RunState) -> Vec<AbsentValue> {
    let position = |a: &AbsentValue| {
        let seq = a.seq.and_then(std::num::NonZeroU64::new)?;
        Some(ValuePosition {
            seq,
            path: a.path.clone(),
        })
    };
    let asked: Vec<ValuePosition> = absent.iter().filter_map(position).collect();
    let held = held_from(events, &asked, from);
    let is_held = |a: &AbsentValue| {
        let same = |held: &ValuePosition| Some(held.seq.get()) == a.seq && held.path == a.path;
        held.iter().any(same)
    };
    absent.into_iter().filter(is_held).collect()
}
