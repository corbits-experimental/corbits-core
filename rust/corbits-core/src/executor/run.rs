//! One `run` of one run (§5.1) up to its first decision: the log read and
//! made whole, its director resolved, its lease taken and fenced.

use std::num::NonZeroU64;
use std::sync::Arc;

use serde_json::Value;

use super::batch::{fold_event, scoped, Envelope};
use super::cycle::Cycle;
use super::kept::Kept;
use super::lease::HeldLease;
use super::{Executor, ExecutorError, RunOutcome, RunResult};
use crate::blobs::held::held_from;
use crate::blobs::spill::{absent_values, fill, stored_values, AbsentValue};
use crate::blobs::store::BlobStore;
use crate::cancelled::unless_cancelled;
use crate::director::Director;
use crate::event::decision::ValuePosition;
use crate::event::{parse_event, Event, Failure, Id, NewInput, FORMAT};
use crate::json::to_json;
use crate::modules::Module;
use crate::parked;
use crate::ports::{AppendRequest, AppendResult, PortErrorKind, ReadRequest};
use crate::state::RunState;

/// A run's log as it is folded: every value the run's blobs hold back in
/// its place.
struct Log {
    /// The state its events follow.
    from: Arc<RunState>,
    events: Vec<Event>,
    /// The values its blobs do not hold.
    absent: Vec<AbsentValue>,
}

/// A run this executor may drive.
struct Resolved {
    seen: Arc<RunState>,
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
    RunResult { status, head }
}

fn refused(refusal: Failure, head: u64) -> RunResult {
    result(RunOutcome::Refused(refusal), head)
}

fn same_modules(a: &[Arc<dyn Module>], b: &[Arc<dyn Module>]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| Arc::ptr_eq(a, b))
}

/// The carriers with every spilled value the run's blobs hold back in place.
async fn filled(
    blobs: Option<&dyn BlobStore>,
    run_id: &Id,
    carriers: Vec<Value>,
) -> Result<Vec<Value>, ExecutorError> {
    let Some(blobs) = blobs else {
        return Ok(carriers);
    };
    if carriers
        .iter()
        .all(|carrier| carrier.get("blobs").is_none())
    {
        return Ok(carriers);
    }
    let stored = stored_values(blobs, run_id, &carriers).await?;
    let (filled, _) = fill(&carriers, &stored).map_err(|source| ExecutorError::WrongBytes {
        run_id: run_id.clone(),
        source,
    })?;
    Ok(filled)
}

impl Executor {
    /// An input as the run reads it, its spilled values back in place.
    pub(super) async fn filled_input(
        &self,
        run_id: &Id,
        input: &NewInput,
    ) -> Result<Value, ExecutorError> {
        let blobs = self.options.blobs.as_deref();
        let mut one = filled(blobs, run_id, vec![input.as_value().clone()]).await?;
        Ok(one.pop().unwrap_or_default())
    }

    /// The run's events from `from_seq` on.
    async fn events(&self, run_id: &Id, from_seq: u64) -> Result<Vec<Event>, ExecutorError> {
        let read = ReadRequest {
            from_seq: NonZeroU64::new(from_seq),
            ..ReadRequest::new(run_id.clone())
        };
        let events = self.options.log_store.read(read).await?;
        // A call is made with the run its events name, so another run's
        // would hand this one's ports its bytes and its principal.
        for (seq, event) in (from_seq..).zip(&events) {
            if event.run_id != *run_id || event.seq != seq {
                let run_id = run_id.clone();
                return Err(ExecutorError::WrongLog { run_id, seq });
            }
        }
        Ok(events)
    }

    /// Whether the log still has an event at `seq`: one deleted, or put
    /// back from an older copy, is shorter than a state folded before.
    async fn reaches(&self, run_id: &Id, seq: u64) -> Result<bool, ExecutorError> {
        let read = ReadRequest {
            from_seq: NonZeroU64::new(seq),
            limit: Some(1),
            ..ReadRequest::new(run_id.clone())
        };
        Ok(!self.options.log_store.read(read).await?.is_empty())
    }

    /// The run's log after `from`, or from its start when `from` is no
    /// longer a state of it; or why this executor cannot read it.
    async fn log(
        &self,
        run_id: &Id,
        mut from: Arc<RunState>,
    ) -> Result<Result<Log, Failure>, ExecutorError> {
        let mut events = match self.events(run_id, from.head + 1).await {
            Ok(events) => events,
            // A store that reads its log as text meets the format first.
            Err(ExecutorError::Port(error)) if error.kind() == PortErrorKind::UnsupportedFormat => {
                return Ok(Err(Failure::new("unsupported-format", error.message())));
            }
            Err(error) => return Err(error),
        };
        if from.head > 0 {
            // An erasure takes values a kept state was folded with.
            let erases = |event: &Event| event.payload.kind() == "values.erased";
            let stale = if events.is_empty() {
                !self.reaches(run_id, from.head).await?
            } else {
                events.iter().any(erases)
            };
            if stale {
                from = Arc::default();
                events = self.events(run_id, 1).await?;
            }
        }
        if let Some(unknown) = events.iter().find(|event| event.v() != FORMAT) {
            let (seq, v) = (unknown.seq, unknown.v());
            let message = format!("seq {seq}: format {v}, and this reader reads up to {FORMAT}");
            return Ok(Err(Failure::new("unsupported-format", message)));
        }
        let (events, absent) = self.with_values(run_id, events).await?;
        Ok(Ok(Log {
            from,
            events,
            absent,
        }))
    }

    /// These events with their spilled values back in place, and the values
    /// that the run's blobs do not hold.
    async fn with_values(
        &self,
        run_id: &Id,
        events: Vec<Event>,
    ) -> Result<(Vec<Event>, Vec<AbsentValue>), ExecutorError> {
        if events.iter().all(|event| event.blobs.is_none()) {
            return Ok((events, Vec::new()));
        }
        let stored = events.iter().map(to_json).collect();
        let values = filled(self.options.blobs.as_deref(), run_id, stored).await?;
        let absent = absent_values(&values);
        let parse = |(event, value): (&Event, Value)| {
            parse_event(value).map_err(|source| ExecutorError::UnreadableEvent {
                run_id: run_id.clone(),
                seq: event.seq,
                source,
            })
        };
        let parsed: Result<_, _> = events.iter().zip(values).map(parse).collect();
        Ok((parsed?, absent))
    }

    /// The run's state at the log's head, read on from `from`, or why this
    /// executor cannot take it.
    async fn read(
        &self,
        run_id: &Id,
        from: Arc<RunState>,
        modules: &[Arc<dyn Module>],
    ) -> Result<Result<Arc<RunState>, Failure>, ExecutorError> {
        match self.log(run_id, from).await? {
            Ok(log) => folded(run_id, &log, modules),
            Err(refusal) => Ok(Err(refusal)),
        }
    }

    /// The run's state and the director that decides it, or how `run`
    /// answers without its lease.
    async fn resolve(&self, run_id: &Id) -> Result<Result<Resolved, RunResult>, ExecutorError> {
        let options = &self.options;
        let kept = self.states.get(run_id);
        let kept_head = kept.state.head;
        let refuse = |refusal, head| {
            self.states.forget(run_id);
            Ok(Err(refused(refusal, head)))
        };
        let log = match self.log(run_id, kept.state).await? {
            Ok(log) => log,
            Err(refusal) => return refuse(refusal, kept_head),
        };
        let mut seen = match folded(run_id, &log, &kept.modules)? {
            Ok(seen) => seen,
            Err(refusal) => return refuse(refusal, kept_head),
        };
        let Some(reference) = seen.status.director_ref.clone() else {
            return Ok(Err(result(RunOutcome::Idle, 0)));
        };
        // Where a parked run goes back to an earlier version, the first batch
        // decided under that records so.
        let director = parked::resolve(&*options.directors, run_id, &seen);
        let fails = options.fail_unresolved && !options.directors.holds(&reference);
        if director.is_none() && !fails && !seen.is_terminal() {
            self.states.forget(run_id);
            let director = reference.to_string();
            return Ok(Err(result(RunOutcome::Unresolved { director }, seen.head)));
        }
        let modules = director
            .as_ref()
            .map(|d| d.modules().to_vec())
            .unwrap_or_default();
        if !same_modules(&modules, &kept.modules) {
            // A log in hand from its start is only folded again.
            let read = if log.from.head == 0 {
                folded(run_id, &log, &modules)?
            } else {
                self.read(run_id, Arc::default(), &modules).await?
            };
            seen = match read {
                Ok(seen) => seen,
                Err(refusal) => return refuse(refusal, kept_head),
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
            let (name, version) = (spec.name(), spec.version());
            if let Some(unread) = state.modules.get(name).and_then(|held| held.unread) {
                let reads: Vec<String> = (spec.reads().iter().chain([&version]))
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
                _ if spec.ops().is_empty() => None,
                None => Some(format!("no \"{name}\" adapter was given")),
                Some(adapter) => (spec.ops().keys())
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
        let Some(resolved) = unless_cancelled(&self.halt, self.resolve(run_id)).await else {
            return Err(ExecutorError::Stopped);
        };
        let resolved = match resolved? {
            Ok(resolved) => resolved,
            Err(answer) => return Ok(answer),
        };
        let head = resolved.seen.head;
        let Some(lease) = HeldLease::take(self, run_id).await? else {
            return Ok(result(RunOutcome::Busy, head));
        };
        let driving = self.states.drive(run_id);
        let mut left = Left::default();
        let ran = self.drive(run_id, resolved, &lease, &mut left).await;
        let rests = (ran.as_ref())
            .is_ok_and(|ran| matches!(ran.status, RunOutcome::Done(_) | RunOutcome::Idle));
        // Before the release, so a later holder's state is never replaced.
        driving.leave(left.kept.filter(|kept| !kept.state.is_terminal()));
        lease.release(!rests || left.owed).await;
        ran
    }

    /// Steps 4 to 7 of §5.1, under a lease.
    async fn drive(
        &self,
        run_id: &Id,
        resolved: Resolved,
        lease: &HeldLease,
        left: &mut Left,
    ) -> Result<RunResult, ExecutorError> {
        let Resolved {
            seen,
            director,
            modules,
        } = resolved;
        let seen_head = seen.head;
        let Some(head) = self.fence(run_id, lease).await? else {
            return Ok(result(RunOutcome::Lost, seen_head));
        };
        let state = if head == seen_head {
            seen
        } else {
            let from = if head < seen_head {
                Arc::default()
            } else {
                seen
            };
            let read = self.read(run_id, from, &modules);
            let Some(read) = unless_cancelled(&lease.halt, read).await else {
                return Ok(result(RunOutcome::Lost, seen_head));
            };
            match read? {
                Ok(state) => state,
                Err(refusal) => return Ok(refused(refusal, seen_head)),
            }
        };
        let envelope = Envelope {
            executor: self,
            run_id: run_id.clone(),
            lease: lease.lease,
            modules: modules.clone(),
        };
        let mut cycle = Cycle::new(envelope, director, lease, state);
        let ran = cycle.run().await;
        let (state, owed) = cycle.finish();
        let answer = ran.map(|status| result(status, state.head));
        left.owed = owed;
        left.kept = Some(Kept { state, modules });
        answer
    }

    /// The fencing append (§2.2): whatever was appended before it is read
    /// after it, and nothing older lands once it did. Answers the log's
    /// head, or `None` when the lease is lost.
    async fn fence(&self, run_id: &Id, lease: &HeldLease) -> Result<Option<u64>, ExecutorError> {
        let fence = AppendRequest::new(run_id.clone(), lease.lease, 0, Vec::new());
        let fenced = self.options.log_store.append(fence);
        let Some(fenced) = unless_cancelled(&lease.halt, fenced).await else {
            return Ok(None);
        };
        let AppendResult::Ok { head, .. } = fenced? else {
            lease.refused();
            return Ok(None);
        };
        Ok(Some(head))
    }
}

/// The state at the end of the log, or, when it still holds a value the
/// run's blobs do not, the refusal that names them (§3.7).
fn folded(
    run_id: &Id,
    log: &Log,
    modules: &[Arc<dyn Module>],
) -> Result<Result<Arc<RunState>, Failure>, ExecutorError> {
    let mut state = log.from.clone();
    if !log.events.is_empty() {
        let state = Arc::make_mut(&mut state);
        let modules = scoped(modules);
        for event in &log.events {
            fold_event(state, &modules, event)?;
        }
    }
    if log.absent.is_empty() || state.is_terminal() {
        return Ok(Ok(state));
    }
    let absent = still_held(log);
    if absent.is_empty() {
        return Ok(Ok(state));
    }
    let named =
        |a: &&AbsentValue| format!("seq {} {} {}", a.seq.unwrap_or_default(), a.path, a.blob);
    let named: Vec<String> = absent.iter().map(named).collect();
    let message = format!(
        "run {run_id} names values its blob store does not hold: {}",
        named.join(", ")
    );
    Ok(Err(Failure::new("blobs-absent", message)))
}

/// Of the absent values, those the state at the end of the log still holds.
fn still_held(log: &Log) -> Vec<&AbsentValue> {
    let position = |a: &AbsentValue| {
        let seq = a.seq.and_then(std::num::NonZeroU64::new)?;
        Some(ValuePosition {
            seq,
            path: a.path.clone(),
        })
    };
    let asked: Vec<ValuePosition> = log.absent.iter().filter_map(position).collect();
    let held = held_from(&log.events, &asked, (*log.from).clone());
    let is_held = |a: &&AbsentValue| {
        let same = |held: &ValuePosition| Some(held.seq.get()) == a.seq && held.path == a.path;
        held.iter().any(same)
    };
    log.absent.iter().filter(is_held).collect()
}
