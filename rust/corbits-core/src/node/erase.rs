//! Taking a run's content away (§3.7): all of it, some of its values, what
//! no event names, or the run itself.

use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;

use serde_json::{json, Value};

use super::LeaseAnswer;
use crate::blobs::bytes::listing_bytes;
use crate::blobs::held::held_values;
use crate::blobs::spill::Erased;
use crate::blobs::store::Deleting;
use crate::blobs::{entries, is_empty, payload_paths, value_entries};
use crate::event::decision::{BytesRef, ValuePosition, ValueRef};
use crate::event::text::{BlobName, Principal};
use crate::event::{Event, Failure, Id, NewInput};
use crate::json::{object, to_json, value_at};
use crate::state::{fold, RunState};

/// A call the driver makes of a store once the verdict stands, each one a
/// repeat may make again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reconcile {
    /// Give the lease back retired: the run's id is never leased again.
    LeaseRetire,
    /// Drop the run's queue and take no more for it.
    InboxClose,
    /// Drop the run's queue.
    InboxDelete,
    /// Delete the run's blobs and take no more for it.
    BlobsClose,
    /// Delete these of the run's blobs.
    BlobsDelete(Deleting),
    /// Delete the run's log.
    LogDelete,
}

/// What a node appends, at what head; an append refused there answers
/// `refused`.
#[derive(Clone, Debug, PartialEq)]
pub struct Append {
    /// The head the events go after.
    pub expected_seq: u64,
    /// Each event's `kind` and `data`.
    pub events: Vec<Value>,
    /// What a refused append answers.
    pub refused: Failure,
}

/// A verdict on taking content away: the refusal if any, the calls to make
/// before the append, the append, and the calls after it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Verdict {
    /// Why the content stays, when it does.
    pub refused: Option<Failure>,
    /// The calls made before the append.
    pub before: Vec<Reconcile>,
    /// The record of what is taken.
    pub append: Option<Append>,
    /// The calls made once the append is in.
    pub reconcile: Vec<Reconcile>,
}

impl From<Failure> for Verdict {
    fn from(refused: Failure) -> Self {
        Self {
            refused: Some(refused),
            ..Self::default()
        }
    }
}

/// The run as the node read it under its lease. `head` is asked of the log
/// store alone when the lease is retired and the log not read.
#[derive(Clone, Copy, Debug)]
pub struct Facts<'a> {
    /// The run.
    pub run_id: &'a Id,
    /// How its lease answered the node.
    pub lease: LeaseAnswer,
    /// Its whole log, from seq 1.
    pub events: &'a [Event],
    /// The head the log store gave.
    pub head: Option<u64>,
}

/// The refusal of a run whose lease another holds. A repeat may be taken.
pub fn run_busy(run_id: &Id) -> Failure {
    Failure::new(
        "run-busy",
        format!("run {run_id} is held by another executor"),
    )
}

/// The refusal of a run that was deleted, whose id is spent.
pub fn run_deleted(run_id: &Id) -> Failure {
    Failure::new(
        "run-deleted",
        format!("run {run_id} was deleted: a run id is used once"),
    )
}

/// The refusal of a run with no log.
pub fn no_such_run(run_id: &Id) -> Failure {
    Failure::new("no-such-run", format!("no such run {run_id}"))
}

fn run_live(run_id: &Id) -> Failure {
    let message = format!("run {run_id} has not ended: cancel it first");
    Failure::new("run-live", message)
}

const CLOSE: [Reconcile; 2] = [Reconcile::InboxClose, Reconcile::BlobsClose];

impl Facts<'_> {
    /// Why a node that does not hold the run, or finds no log, does nothing.
    fn unheld(&self) -> Option<Failure> {
        match self.lease {
            LeaseAnswer::Busy => Some(run_busy(self.run_id)),
            LeaseAnswer::Retired => Some(run_deleted(self.run_id)),
            LeaseAnswer::Held(_) if self.events.is_empty() => Some(no_such_run(self.run_id)),
            LeaseAnswer::Held(_) => None,
        }
    }

    fn state(&self) -> RunState {
        fold(self.events, None)
    }

    fn log(&self) -> Vec<Value> {
        self.events.iter().map(to_json).collect()
    }
}

/// The append that records what is taken of a run whose log ends at `head`.
fn record(
    run_id: &Id,
    head: usize,
    values: Option<&[ValueRef]>,
    principal: Option<&Principal>,
) -> Append {
    let data = object([
        ("values", values.map(|values| json!(values))),
        ("principal", principal.map(|principal| json!(principal))),
    ]);
    Append {
        expected_seq: head as u64,
        events: vec![json!({ "kind": "values.erased", "data": data })],
        refused: run_busy(run_id),
    }
}

fn seq_of(event: &Value) -> u64 {
    event["seq"].as_u64().unwrap_or_default()
}

/// The event at `seq` of a whole log.
fn event_at(log: &[Value], seq: NonZeroU64) -> Option<&Value> {
    let index = usize::try_from(seq.get() - 1).ok()?;
    log.get(index).filter(|event| seq_of(event) == seq.get())
}

/// Every value of an ended run: its blobs go, and the log records it. A
/// value still in its event cannot, since an event is never changed, and
/// refuses it: `over`, the node's spill threshold, is for that refusal to
/// name.
pub fn erase_run(facts: &Facts, principal: Option<&Principal>, over: usize) -> Verdict {
    if let Some(refused) = facts.unheld() {
        return refused.into();
    }
    if !facts.state().is_terminal() {
        return run_live(facts.run_id).into();
    }
    let log = facts.log();
    let recorded = log.last().is_some_and(|last| {
        last["kind"] == "values.erased" && last["data"].get("values").is_none()
    });
    if recorded {
        return Verdict {
            reconcile: CLOSE.to_vec(),
            ..Verdict::default()
        };
    }
    let inline = inline_values(&log);
    if let Some((seq, path)) = inline.first() {
        return Failure::new("values-inline", format!(
            "run {} holds {} values in its events, which are never changed, the first at seq {seq} {path}: this node keeps values of up to {over} bytes in their events; delete the run instead, or run the node with spill: {{ over: 0 }} so every value of a run is erasable",
            facts.run_id, inline.len(),
        )).into();
    }
    Verdict {
        before: CLOSE.to_vec(),
        append: Some(record(facts.run_id, log.len(), None, principal)),
        ..Verdict::default()
    }
}

/// The values of a log that are in their events, not in a blob.
fn inline_values(log: &[Value]) -> Vec<(u64, &'static str)> {
    let mut inline = Vec::new();
    for event in log {
        let spilled = value_entries(event);
        for path in payload_paths(event) {
            let held = value_at(&event["data"], path);
            let held = held.is_some_and(|value| !value.is_null() && !is_empty(value));
            if held && !spilled.iter().any(|entry| entry.path == path) {
                inline.push((seq_of(event), path));
            }
        }
    }
    inline
}

/// An ended run whole: its lease is retired first, so nothing of it is
/// made again, and its log goes last, so a repeat finds what is left.
pub fn delete_run(facts: &Facts) -> Verdict {
    let mut all = CLOSE.to_vec();
    all.push(Reconcile::LogDelete);
    let mut verdict = Verdict::default();
    match facts.lease {
        LeaseAnswer::Busy => return run_busy(facts.run_id).into(),
        LeaseAnswer::Retired if facts.head.unwrap_or(0) == 0 => {
            return no_such_run(facts.run_id).into()
        }
        LeaseAnswer::Retired => {}
        LeaseAnswer::Held(_) if facts.events.is_empty() => {
            // A start that died before its log may have left content.
            verdict.refused = Some(no_such_run(facts.run_id));
            verdict.reconcile = vec![
                Reconcile::BlobsDelete(Deleting::All),
                Reconcile::InboxDelete,
            ];
            return verdict;
        }
        LeaseAnswer::Held(_) if !facts.state().is_terminal() => {
            return run_live(facts.run_id).into()
        }
        LeaseAnswer::Held(_) => verdict.reconcile.push(Reconcile::LeaseRetire),
    }
    verdict.reconcile.extend(all);
    verdict
}

/// The most queued inputs a node reads to see what they name.
pub const QUEUED_READ: NonZeroU64 = NonZeroU64::new(1_000).unwrap();

/// Every blob no event and no queued input names.
pub fn erase_unnamed(facts: &Facts, queued: &[NewInput]) -> Verdict {
    if let Some(refused) = facts.unheld() {
        return refused.into();
    }
    // More may be queued than was read, naming blobs this would take.
    if queued.len() as u64 >= QUEUED_READ.get() {
        return run_busy(facts.run_id).into();
    }
    let carriers = facts.log().into_iter().chain(queued.iter().map(listed));
    let mut seen: HashSet<BlobName> = HashSet::new();
    let mut except = Vec::new();
    for entry in carriers.flat_map(|carrier| entries(&carrier)) {
        if !seen.contains(&entry.blob) {
            except.push(entry.blob.to_string());
            seen.insert(entry.blob);
        }
    }
    Verdict {
        reconcile: vec![Reconcile::BlobsDelete(Deleting::Except(except))],
        ..Verdict::default()
    }
}

/// A queued input with the bytes it names listed.
fn listed(input: &NewInput) -> Value {
    listing_bytes(input.as_value().clone())
}

/// What erasing some values of a run takes: values by position, and bytes
/// by their blob.
#[derive(Clone, Debug)]
pub struct ErasePlan {
    run_id: Id,
    log: Vec<Value>,
    /// The values asked for by position.
    positions: Vec<ValuePosition>,
    /// Their blobs.
    ids: Vec<BlobName>,
    /// The bytes those values list, and those asked for by blob.
    bytes: Vec<BlobName>,
    live: bool,
}

fn position(value: &ValueRef) -> Option<&ValuePosition> {
    match value {
        ValueRef::Position(position) => Some(position),
        ValueRef::Bytes(_) => None,
    }
}

fn named(position: &ValuePosition) -> String {
    format!("seq {} {}", position.seq, position.path)
}

/// What erasing `values` takes. `over`, the node's spill threshold, is for
/// a refusal to name.
///
/// # Errors
///
/// Why they cannot be erased: one is not a value of the run or is still in
/// its event, or the state of a run that has not ended holds one.
pub fn plan_values(facts: &Facts, values: &[ValueRef], over: usize) -> Result<ErasePlan, Failure> {
    if let Some(refused) = facts.unheld() {
        return Err(refused);
    }
    let log = facts.log();
    let positions: Vec<ValuePosition> = values.iter().filter_map(position).cloned().collect();
    let ids = blobs_of(facts.run_id, &log, &positions, over)?;
    let mut bytes = Vec::new();
    for value in &positions {
        let listed = event_at(&log, value.seq).map(entries).unwrap_or_default();
        let listed = listed.into_iter();
        let of_value = listed.filter(|e| e.media_type.is_some() && e.path == value.path);
        bytes.extend(of_value.map(|entry| entry.blob));
    }
    let mut named = values.iter().filter_map(|value| match value {
        ValueRef::Bytes(value) => Some(&value.blob),
        ValueRef::Position(_) => None,
    });
    if let Some(first) = named.next() {
        let listed = listed_blobs(&log);
        for blob in std::iter::once(first).chain(named) {
            check_bytes(facts.run_id, &listed, blob)?;
            bytes.push(blob.clone());
        }
    }
    let mut seen = HashSet::new();
    bytes.retain(|blob| seen.insert(blob.clone()));
    let live = !facts.state().is_terminal();
    if live {
        refuse_held(facts, &log, &positions, &bytes)?;
    }
    Ok(ErasePlan {
        run_id: facts.run_id.clone(),
        log,
        positions,
        ids,
        bytes,
        live,
    })
}

/// The blob of each value asked for, or why one has none.
fn blobs_of(
    run_id: &Id,
    log: &[Value],
    values: &[ValuePosition],
    over: usize,
) -> Result<Vec<BlobName>, Failure> {
    let blob_of = |value: &ValuePosition| {
        let event = event_at(log, value.seq);
        let listed = event.map(entries).unwrap_or_default();
        let mut listed = listed.into_iter().filter(|entry| entry.path == value.path);
        let spilled = listed.clone().find(|entry| entry.media_type.is_none());
        if let Some(entry) = spilled {
            return Ok(entry.blob);
        }
        let at = named(value);
        if !event.is_some_and(|event| payload_paths(event).contains(&value.path.as_str())) {
            let message = format!("{at} is not a value of run {run_id}");
            return Err(Failure::new("invalid-request", message));
        }
        let bytes = match listed.next() {
            Some(entry) => format!(
                "the bytes it lists are erasable by their blob, {{ blob: \"{}\" }}",
                entry.blob
            ),
            None => "bytes are erasable by their blob, { blob }, at any threshold".into(),
        };
        Err(Failure::new("invalid-request", format!(
            "{at} is in its event, not in a blob, and an event is never changed: this node keeps values of up to {over} bytes in their events; a node whose values must be erasable spills them all (spill: {{ over: 0 }}) from a run's first event; {bytes}"
        )))
    };
    values.iter().map(blob_of).collect()
}

/// Every blob the log lists, and whether it lists it as bytes alone.
fn listed_blobs(log: &[Value]) -> HashMap<BlobName, bool> {
    let mut listed = HashMap::new();
    for entry in log.iter().flat_map(entries) {
        *listed.entry(entry.blob).or_insert(true) &= entry.media_type.is_some();
    }
    listed
}

/// Refuses a blob the log does not list as bytes.
fn check_bytes(
    run_id: &Id,
    listed: &HashMap<BlobName, bool>,
    blob: &BlobName,
) -> Result<(), Failure> {
    let message = match listed.get(blob) {
        Some(true) => return Ok(()),
        Some(false) => format!("blob {blob} holds a value run {run_id} spilled, not bytes: erase the value by its position, {{ seq, path }}"),
        None => format!("no event of run {run_id} lists blob {blob} as bytes"),
    };
    Err(Failure::new("invalid-request", message))
}

/// Refuses what the state of a live run still holds: a value asked for, or
/// another that lists bytes going with it.
fn refuse_held(
    facts: &Facts,
    log: &[Value],
    asked: &[ValuePosition],
    bytes: &[BlobName],
) -> Result<(), Failure> {
    let bytes: HashSet<&BlobName> = bytes.iter().collect();
    let mut values = asked.to_vec();
    let mut seen: HashSet<(NonZeroU64, String)> =
        asked.iter().map(|v| (v.seq, v.path.clone())).collect();
    for event in log {
        let Some(seq) = NonZeroU64::new(seq_of(event)) else {
            continue;
        };
        for entry in entries(event) {
            let taken = entry.media_type.is_some() && bytes.contains(&entry.blob);
            if taken && seen.insert((seq, entry.path.clone())) {
                let path = entry.path;
                values.push(ValuePosition { seq, path });
            }
        }
    }
    let held = held_values(facts.events, &values);
    if held.is_empty() {
        return Ok(());
    }
    let says = |value: &ValuePosition| {
        let with = if asked.contains(value) {
            ""
        } else {
            " (listing bytes erased with it)"
        };
        format!("{}{with}", named(value))
    };
    let what: Vec<String> = held.iter().map(says).collect();
    Err(Failure::new("value-in-use", format!(
        "run {} has not ended and its state holds {}: a turn is held until a turn.compacted covers it, an intent's input until its outcome, a gate's request until the gate clears, and the trigger and a workflow's or a module's values until the run ends",
        facts.run_id, what.join(", "),
    )))
}

impl ErasePlan {
    /// Whether the verdict turns on what the inbox still holds.
    pub fn needs_queue(&self) -> bool {
        self.live && !self.bytes.is_empty()
    }

    /// The verdict on the plan. `queued` is what the run's inbox holds, up
    /// to [`QUEUED_READ`] of it; without it a plan that
    /// [needs it](Self::needs_queue) is refused, since an input queued may
    /// name bytes the erasure would take.
    pub fn verdict(self, queued: Option<&[NewInput]>, principal: Option<&Principal>) -> Verdict {
        if self.needs_queue() {
            let Some(queued) = queued else {
                return run_busy(&self.run_id).into();
            };
            if let Some(refused) = self.queued_bytes(queued) {
                return refused.into();
            }
        }
        let fresh = self.unrecorded();
        let append = (!fresh.is_empty())
            .then(|| record(&self.run_id, self.log.len(), Some(&fresh), principal));
        let ids = self.ids.iter().chain(&self.bytes);
        let ids = ids.map(BlobName::to_string).collect();
        Verdict {
            append,
            reconcile: vec![Reconcile::BlobsDelete(Deleting::Only(ids))],
            ..Verdict::default()
        }
    }

    /// Refuses bytes an input queued for the run names.
    fn queued_bytes(&self, queued: &[NewInput]) -> Option<Failure> {
        let mut named = queued.iter().flat_map(|input| entries(&listed(input)));
        let hit =
            named.find(|entry| entry.media_type.is_some() && self.bytes.contains(&entry.blob))?;
        Some(Failure::new("value-in-use", format!(
            "run {} has not ended and an input queued for it names blob {}, bytes the erasure takes: erase once the run has taken the input",
            self.run_id, hit.blob,
        )))
    }

    /// What the log does not say is gone already.
    fn unrecorded(&self) -> Vec<ValueRef> {
        let erased = Erased::by(&self.log);
        let values = (self.positions.iter())
            .filter(|value| !erased.has(Some(value.seq.get()), &value.path))
            .map(|value| ValueRef::Position(value.clone()));
        let bytes = (self.bytes.iter())
            .filter(|blob| erased.through == 0 && !erased.blobs.contains(blob.as_str()))
            .map(|blob| ValueRef::Bytes(BytesRef { blob: blob.clone() }));
        values.chain(bytes).collect()
    }
}
