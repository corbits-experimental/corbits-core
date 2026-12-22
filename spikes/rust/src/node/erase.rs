//! Taking a run's content away (§3.7): all of it, some of its values, what
//! no event names, or the run itself.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::LeaseAnswer;
use crate::blobs::bytes::listing_bytes;
use crate::blobs::held::held_values;
use crate::blobs::spill::Erased;
use crate::blobs::{entries, is_empty, payload_paths, value_entries};
use crate::event::decision::{ValuePosition, ValueRef};
use crate::event::{Event, Failure};
use crate::json::{object, to_json, value_at};
use crate::state::{fold, RunState};

/// A call the driver makes of a store once the verdict stands, each one a
/// repeat may make again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Reconcile {
    #[serde(rename = "lease.retire")]
    LeaseRetire,
    #[serde(rename = "inbox.close")]
    InboxClose,
    #[serde(rename = "inbox.delete")]
    InboxDelete,
    #[serde(rename = "blobs.close")]
    BlobsClose,
    #[serde(rename = "blobs.delete")]
    BlobsDelete {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        except: Option<Vec<String>>,
    },
    #[serde(rename = "logStore.delete")]
    LogDelete,
}

/// What a node appends, at what head; an append refused there answers
/// `refused`.
#[derive(Clone, Debug, PartialEq)]
pub struct Append {
    pub expected_seq: u64,
    pub events: Vec<Value>,
    pub refused: Failure,
}

/// A verdict on taking content away: the refusal if any, the calls to make
/// before the append, the append, and the calls after it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Verdict {
    pub refused: Option<Failure>,
    pub before: Vec<Reconcile>,
    pub append: Option<Append>,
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
#[derive(Clone, Debug)]
pub struct Facts<'a> {
    pub run_id: &'a str,
    pub lease: LeaseAnswer,
    pub events: &'a [Event],
    pub head: Option<u64>,
}

pub fn run_busy(run_id: &str) -> Failure {
    Failure::new(
        "run-busy",
        format!("run {run_id} is held by another: try again"),
    )
}

pub fn run_deleted(run_id: &str) -> Failure {
    Failure::new("run-deleted", format!("run {run_id} was deleted"))
}

pub fn no_such_run(run_id: &str) -> Failure {
    Failure::new("no-such-run", format!("no such run {run_id}"))
}

fn run_live(run_id: &str) -> Failure {
    let message = format!("run {run_id} has not ended: cancel it first");
    Failure::new("run-live", message)
}

const CLOSE: [Reconcile; 2] = [Reconcile::InboxClose, Reconcile::BlobsClose];

const fn delete_blobs() -> Reconcile {
    Reconcile::BlobsDelete {
        ids: None,
        except: None,
    }
}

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

    fn record(&self, values: Option<&[ValueRef]>, principal: Option<&str>) -> Append {
        let data = object([
            ("values", values.map(|values| json!(values))),
            ("principal", principal.map(|principal| json!(principal))),
        ]);
        Append {
            expected_seq: self.events.len() as u64,
            events: vec![json!({ "kind": "values.erased", "data": data })],
            refused: run_busy(self.run_id),
        }
    }
}

fn seq_of(event: &Value) -> u64 {
    event["seq"].as_u64().unwrap_or_default()
}

/// Every value of an ended run: its blobs go, and the log records it. A
/// value still in its event cannot, since an event is never changed.
pub fn erase_run(facts: &Facts, principal: Option<&str>, over: usize) -> Verdict {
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
        append: Some(facts.record(None, principal)),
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
            verdict.reconcile = vec![delete_blobs(), Reconcile::InboxDelete];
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
pub const QUEUED_READ: usize = 1_000;

/// Every blob no event and no queued input names.
pub fn erase_unnamed(facts: &Facts, queued: &[Value]) -> Verdict {
    if let Some(refused) = facts.unheld() {
        return refused.into();
    }
    // More may be queued than was read, naming blobs this would take.
    if queued.len() >= QUEUED_READ {
        return run_busy(facts.run_id).into();
    }
    let queued = queued.iter().map(|input| listing_bytes(input.clone()));
    let mut except: Vec<String> = Vec::new();
    for carrier in facts.log().into_iter().chain(queued) {
        for entry in entries(&carrier) {
            if !except.contains(&entry.blob.to_string()) {
                except.push(entry.blob.to_string());
            }
        }
    }
    Verdict {
        reconcile: vec![Reconcile::BlobsDelete {
            ids: None,
            except: Some(except),
        }],
        ..Verdict::default()
    }
}

/// Some values of a run, by position, and bytes by their blob.
pub struct ErasePlan {
    /// The blobs of the values asked for.
    ids: Vec<String>,
    /// The bytes those values list, and those asked for by blob.
    bytes: Vec<String>,
    live: bool,
}

impl ErasePlan {
    /// Whether the verdict turns on what the inbox still holds.
    pub fn needs_queue(&self) -> bool {
        self.live && !self.bytes.is_empty()
    }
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

/// What erasing `values` takes, or why they cannot be erased.
pub fn plan_values(facts: &Facts, values: &[ValueRef], over: usize) -> Result<ErasePlan, Failure> {
    if let Some(refused) = facts.unheld() {
        return Err(refused);
    }
    let log = facts.log();
    let positions: Vec<ValuePosition> = values.iter().filter_map(position).cloned().collect();
    let ids = blobs_of(facts.run_id, &log, &positions, over)?;
    let mut bytes = Vec::new();
    let mut add = |blob: String| {
        if !bytes.contains(&blob) {
            bytes.push(blob);
        }
    };
    for value in &positions {
        let event = log.iter().find(|event| seq_of(event) == value.seq.get());
        let listed = event.map(entries).unwrap_or_default().into_iter();
        listed
            .filter(|entry| entry.media_type.is_some() && entry.path == value.path)
            .for_each(|entry| add(entry.blob.to_string()));
    }
    for value in values {
        if let ValueRef::Bytes(value) = value {
            check_bytes(facts.run_id, &log, &value.blob)?;
            add(value.blob.to_string());
        }
    }
    let live = !facts.state().is_terminal();
    if live {
        refuse_held(facts, &log, &positions, &bytes)?;
    }
    Ok(ErasePlan { ids, bytes, live })
}

/// The blob of each value asked for, or why one has none.
fn blobs_of(
    run_id: &str,
    log: &[Value],
    values: &[ValuePosition],
    over: usize,
) -> Result<Vec<String>, Failure> {
    let blob_of = |value: &ValuePosition| {
        let event = log.iter().find(|event| seq_of(event) == value.seq.get());
        let listed = event.map(entries).unwrap_or_default();
        let mut listed = listed.into_iter().filter(|entry| entry.path == value.path);
        let spilled = listed.clone().find(|entry| entry.media_type.is_none());
        if let Some(entry) = spilled {
            return Ok(entry.blob.to_string());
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

/// Refuses a blob the log does not list as bytes.
fn check_bytes(run_id: &str, log: &[Value], blob: &str) -> Result<(), Failure> {
    let listed: Vec<_> = (log.iter().flat_map(entries))
        .filter(|entry| *entry.blob == *blob)
        .collect();
    let message = if listed.is_empty() {
        format!("no event of run {run_id} lists blob {blob} as bytes")
    } else if listed.iter().any(|entry| entry.media_type.is_none()) {
        format!("blob {blob} holds a value run {run_id} spilled, not bytes: erase the value by its position, {{ seq, path }}")
    } else {
        return Ok(());
    };
    Err(Failure::new("invalid-request", message))
}

/// Refuses what the state of a live run still holds: a value asked for, or
/// another that lists bytes going with it.
fn refuse_held(
    facts: &Facts,
    log: &[Value],
    asked: &[ValuePosition],
    bytes: &[String],
) -> Result<(), Failure> {
    let mut values = asked.to_vec();
    for event in log {
        for entry in entries(event) {
            let listing = json!({ "seq": event["seq"], "path": entry.path });
            let Ok(listing) = serde_json::from_value::<ValuePosition>(listing) else {
                continue;
            };
            let taken = entry.media_type.is_some() && bytes.contains(&entry.blob.to_string());
            if taken && !values.contains(&listing) {
                values.push(listing);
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

/// The verdict on a plan, given what the inbox holds when it needs it.
pub fn erase_values(
    facts: &Facts,
    plan: &ErasePlan,
    values: &[ValueRef],
    queued: &[Value],
    principal: Option<&str>,
) -> Verdict {
    let ErasePlan { ids, bytes, live } = plan;
    if *live {
        let queued = queued.iter().map(|input| listing_bytes(input.clone()));
        let hit = queued
            .flat_map(|input| entries(&input))
            .find(|entry| entry.media_type.is_some() && bytes.contains(&entry.blob.to_string()));
        if let Some(entry) = hit {
            return Failure::new("value-in-use", format!(
                "run {} has not ended and an input queued for it names blob {}, bytes the erasure takes: erase once the run has taken the input",
                facts.run_id, entry.blob,
            )).into();
        }
    }
    let erased = Erased::by(&facts.log());
    let mut fresh: Vec<Value> = (values.iter().filter_map(position))
        .filter(|value| !erased.has(Some(value.seq.get()), &value.path))
        .map(|value| json!(value))
        .collect();
    let gone: HashSet<&String> = erased.blobs.iter().collect();
    let left = bytes
        .iter()
        .filter(|blob| erased.through == 0 && !gone.contains(blob));
    fresh.extend(left.map(|blob| json!({ "blob": blob })));
    let fresh: Vec<ValueRef> = serde_json::from_value(fresh.into()).unwrap_or_default();
    Verdict {
        append: (!fresh.is_empty()).then(|| facts.record(Some(&fresh), principal)),
        reconcile: vec![Reconcile::BlobsDelete {
            ids: Some(ids.iter().chain(bytes).cloned().collect()),
            except: None,
        }],
        ..Verdict::default()
    }
}
