//! A run's first append: a start's `run.started`, or a fork's prefix.

use std::collections::{BTreeMap, HashMap};

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::lease::{Held, Left};
use super::{asked, events_of, unless_stopped, unput, Node, NodeError};
use crate::blobs::bytes::{copy_blobs, hand_off, renamed};
use crate::blobs::entries;
use crate::blobs::spill::{signed_over, spill_one, SpillRefusal, MAX_EVENT_BYTES, SIGS_FIX};
use crate::blobs::spilling::TakingBack;
use crate::blobs::store::BlobStore;
use crate::child::PARENT_TRIGGER;
use crate::event::decision::RunStarted;
use crate::event::text::Labels;
use crate::event::{parse_new_event, Failure, Id, NewEvent};
use crate::json::to_json;
use crate::node::duties::StartDuty;
use crate::node::erase::{no_such_run, run_busy, run_deleted};
use crate::node::fork::{check_values, prefix_of, value_blobs};
use crate::node::start::{
    first_verdict, FirstFacts, FirstRefusal, StartRequest, StartResult, Unfinished,
};
use crate::node::LeaseAnswer;
use crate::ports::{AppendError, AppendResult};

/// The labels an operator may give a run, beside the node's own.
const MAX_LABELS: usize = 16;
/// What the names of the node's own labels begin with.
const NODE_LABELS: &str = "run.";
/// The run whose start made this one, itself for one an operator started.
const ROOT_LABEL: &str = "run.root";
/// What a start too large for an event is told to do.
const NO_BLOBS_FIX: &str = ": give the node a blob store and its trigger's payload leaves the log";
const SPILLED_FIX: &str = ", even with its payloads in the node's blob store";

/// What a first append writes, made once its run is leased.
enum First<'a> {
    Start { started: &'a RunStarted, id: Id },
    Fork { from: &'a Id, prefix: &'a [Value] },
}

impl First<'_> {
    /// Whether a run that has a log is refused before anything is made.
    fn refuse_logged(&self) -> bool {
        matches!(self, First::Start { .. })
    }
}

fn invalid(message: impl Into<String>) -> Failure {
    Failure::new("invalid-request", message)
}

/// The labels of a run an operator starts: its own, and the node's, which
/// names the run itself as the root of those it will spawn.
fn labels_of(run_id: &Id, given: BTreeMap<String, String>) -> Result<Labels, Failure> {
    if given.len() > MAX_LABELS {
        let count = given.len();
        return Err(invalid(format!(
            "a run takes at most {MAX_LABELS} labels, not {count}"
        )));
    }
    if let Some(name) = given.keys().find(|name| name.starts_with(NODE_LABELS)) {
        return Err(invalid(format!(
            "label {name}: a label beginning {NODE_LABELS} is the node's to write"
        )));
    }
    let mut labels = given;
    labels.insert(ROOT_LABEL.into(), run_id.to_string());
    serde_json::from_value(json!(labels)).map_err(|error| invalid(format!("labels: {error}")))
}

impl Node {
    /// Starts the run an operator asks for, under the id it names or one the
    /// node mints, and answers its id. The run waits for an executor.
    ///
    /// # Errors
    ///
    /// [`NodeError::Refused`] with `invalid-request` for a trigger of type
    /// `parent`, which only a node writes, for labels a run cannot have, or
    /// for a payload that nests too deep; `run-exists`, `run-deleted`,
    /// `too-large` or `blob-not-held` for a start no repeat helps; and
    /// `run-busy` when another holds the run.
    pub async fn start(
        &self,
        request: StartRequest,
        stop: &CancellationToken,
    ) -> Result<Id, NodeError> {
        let run_id = request.run_id.unwrap_or_else(|| (self.ids)());
        // A run's parent is read from its trigger, and is handed the bytes
        // the run names.
        if request.trigger.kind.as_str() == PARENT_TRIGGER {
            return Err(invalid(format!(
                "trigger type {PARENT_TRIGGER} is the node's, for the children it starts"
            ))
            .into());
        }
        let started = RunStarted {
            director_ref: request.director_ref,
            trigger: request.trigger,
            director_hash: request.director_hash,
            principal: request.principal,
            sigs: request.sigs,
            labels: Some(labels_of(&run_id, request.labels.unwrap_or_default())?),
            pool: request.pool,
            schedule_to_start_ms: request.schedule_to_start_ms,
        };
        let draft = json!({ "kind": "run.started", "data": started });
        parse_new_event(self.stamped(&run_id, 1, &draft, &run_id, None))
            .map_err(|error| invalid(format!("run.started: {error}")))?;
        let duty = StartDuty { run_id, started };
        let result = self.start_duty(&duty, stop).await?;
        let fix = if signed_over(&draft, 0) {
            SIGS_FIX
        } else if self.blobs.is_some() {
            SPILLED_FIX
        } else {
            NO_BLOBS_FIX
        };
        Ok(new_run(result, duty.run_id, fix)?)
    }

    /// Writes `run.started` as `duty` gives it, alone at seq 1. What it
    /// spilled for a run it then did not start is deleted.
    ///
    /// This is how the node starts the children a run spawned, and it trusts
    /// the duty: whoever may write one says who the run's parent and
    /// principal are. Start what a caller asks for with
    /// [`start`](Self::start).
    ///
    /// # Errors
    ///
    /// When a store did not answer: the run may have started, and a repeat
    /// answers [`StartResult::Exists`] if it did.
    pub async fn start_duty(
        &self,
        duty: &StartDuty,
        stop: &CancellationToken,
    ) -> Result<StartResult, NodeError> {
        let first = First::Start {
            started: &duty.started,
            id: (self.ids)(),
        };
        self.append_first(&duty.run_id, &first, stop).await
    }

    /// Makes a run of its own that begins with the first `through` events of
    /// run `from`, under `run_id` or an id the node mints, and answers its
    /// id. The bytes those events name are copied, but for what was erased.
    ///
    /// # Errors
    ///
    /// [`NodeError::Refused`] when the run cannot be cut there, with the seqs
    /// it may be cut at, when a value of the prefix was erased, or when the
    /// new run has a log.
    pub async fn fork(
        &self,
        from: &Id,
        through: u64,
        run_id: Option<&Id>,
        stop: &CancellationToken,
    ) -> Result<Id, NodeError> {
        let log = self.read(from, None, stop).await?;
        if log.is_empty() {
            return Err(no_such_run(from).into());
        }
        let log: Vec<Value> = log.iter().map(to_json).collect();
        let prefix = prefix_of(from, &log, through)?;
        let run_id = run_id.map_or_else(|| (self.ids)(), Id::clone);
        if run_id == *from {
            return Err(invalid(format!("a fork of run {from} needs an id of its own")).into());
        }
        let named = value_blobs(prefix);
        let sizes = match self.blob_store().filter(|_| !named.is_empty()) {
            Some(blobs) => asked(stop, blobs.stat(from, &named)).await?,
            None => vec![None; named.len()],
        };
        check_values(&log, prefix, &sizes)?;
        let first = First::Fork { from, prefix };
        let started = self.append_first(&run_id, &first, stop).await?;
        Ok(new_run(started, run_id, NO_BLOBS_FIX)?)
    }

    /// The first append under the run's lease. What was put for one that was
    /// not written is deleted; one that was not answered may be written, and
    /// names what was put.
    async fn append_first(
        &self,
        run_id: &Id,
        first: &First<'_>,
        stop: &CancellationToken,
    ) -> Result<StartResult, NodeError> {
        let mut held = match self.acquire(run_id, self.lease_ttl_ms, stop).await? {
            Ok(held) => held,
            Err(lease) => {
                let facts = FirstFacts {
                    lease,
                    fresh: false,
                    first: None,
                };
                return Ok(first_verdict(facts, first.refuse_logged()).answer);
            }
        };
        let taking = self.blob_store().map(TakingBack::new);
        let blobs = taking.as_ref().map(|taking| taking as &dyn BlobStore);
        let mut sent = false;
        let result = self
            .append_held(run_id, &mut held, first, blobs, &mut sent, stop)
            .await;
        let written = match &result {
            Ok(answer) => *answer == StartResult::Started,
            Err(_) => sent,
        };
        let taken = match taking.filter(|_| !written) {
            Some(taking) => unput(taking, run_id, stop).await,
            None => Ok(()),
        };
        held.release(stop).await;
        let answer = result?;
        taken?;
        Ok(answer)
    }

    async fn append_held(
        &self,
        run_id: &Id,
        held: &mut Held,
        first: &First<'_>,
        blobs: Option<&dyn BlobStore>,
        sent: &mut bool,
        stop: &CancellationToken,
    ) -> Result<StartResult, NodeError> {
        let fresh = asked(stop, self.log_store.head(run_id)).await? == 0;
        held.left = if fresh {
            Left::Finished
        } else {
            Left::Unfinished
        };
        let events = if first.refuse_logged() && !fresh {
            None
        } else {
            let making = self.first_events(run_id, first, held.number, fresh, blobs);
            Some(unless_stopped(stop, making).await??)
        };
        let facts = FirstFacts {
            lease: LeaseAnswer::Held(held.number),
            fresh,
            first: events,
        };
        let verdict = first_verdict(facts, first.refuse_logged());
        let Some(events) = verdict.append else {
            if verdict.release == Some(Unfinished::No) {
                held.left = Left::Finished;
            }
            return Ok(verdict.answer);
        };
        let before = std::mem::replace(&mut held.left, Left::Unknown);
        *sent = true;
        let (answer, left) = match self
            .append(run_id, Some(0), held.number, events, stop)
            .await?
        {
            AppendResult::Ok { .. } => (verdict.answer, Left::Unfinished),
            AppendResult::Err(AppendError::SequenceConflict) => {
                (StartResult::Exists, Left::Unfinished)
            }
            AppendResult::Err(_) => (StartResult::Busy, before),
        };
        held.left = left;
        Ok(answer)
    }

    /// The events a first append makes under a lease, given whether the run
    /// had no log, or why it makes none.
    async fn first_events(
        &self,
        run_id: &Id,
        first: &First<'_>,
        lease: u64,
        fresh: bool,
        blobs: Option<&dyn BlobStore>,
    ) -> Result<Result<Vec<NewEvent>, FirstRefusal>, NodeError> {
        match first {
            First::Start { started, id } => {
                let draft = json!({ "kind": "run.started", "data": started });
                // Measured with its envelope, as the log will store it.
                let event = self.stamped(run_id, lease, &draft, id, None);
                let event = hand_off(blobs, run_id, event).await?;
                match spill_one(blobs, run_id, &event, self.spill_over, 0).await {
                    Ok(event) => Ok(Ok(events_of([event])?)),
                    Err(SpillRefusal::TooLarge(_)) => Ok(Err(FirstRefusal::TooLarge)),
                    Err(SpillRefusal::BlobNotHeld(_)) => Ok(Err(FirstRefusal::BlobNotHeld)),
                    Err(SpillRefusal::Put(error)) => Err(error.into()),
                }
            }
            First::Fork { from, prefix } => {
                let names = match blobs.filter(|_| fresh) {
                    Some(blobs) => {
                        let listed = prefix.iter().flat_map(entries);
                        let ids = listed.map(|entry| entry.blob.to_string()).collect();
                        copy_blobs(blobs, from, run_id, ids).await?
                    }
                    None => HashMap::new(),
                };
                let rehomed = prefix.iter().map(|event| rehome(event, run_id, &names));
                Ok(Ok(events_of(rehomed)?))
            }
        }
    }
}

/// An event of the source as the fork's, its blobs under their names there.
fn rehome(event: &Value, run_id: &Id, names: &HashMap<String, String>) -> Value {
    let mut event = event.clone();
    if let Some(fields) = event.as_object_mut() {
        for key in ["seq", "prev", "proof"] {
            fields.shift_remove(key);
        }
    }
    event["runId"] = json!(run_id);
    renamed(event, names)
}

/// What a caller is told of how a first append came out, `fix` saying what
/// would make one too large fit.
fn new_run(started: StartResult, run_id: Id, fix: &str) -> Result<Id, Failure> {
    Err(match started {
        StartResult::Started => return Ok(run_id),
        StartResult::Exists => Failure::new("run-exists", format!("run {run_id} already exists")),
        StartResult::Busy => run_busy(&run_id),
        StartResult::Deleted => run_deleted(&run_id),
        StartResult::TooLarge => Failure::new("too-large", format!(
            "run {run_id}'s run.started is over the {MAX_EVENT_BYTES} bytes an event may be{fix}"
        )),
        StartResult::BlobNotHeld => Failure::new("blob-not-held", format!(
            "run {run_id}'s start names bytes the run does not hold at the size it states: put them into the run first"
        )),
    })
}
