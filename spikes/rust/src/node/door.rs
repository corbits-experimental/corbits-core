//! The executor door (§4.6): what a node lets a remote executor do of its
//! ports, by its credential and what the node knows of the run.

use serde::Deserialize;
use serde_json::{json, Value};

use super::duties::is_same_input;
use super::unserved::UNSERVED_CODES;
use crate::child::NODE_IDS;
use crate::event::kind::{classify, Class, KindOf};
use crate::event::text::Labels;
use crate::event::{InputId, Name};
use crate::name::match_name;

/// What an executor proved itself to be, and what it may touch.
#[derive(Clone, Debug, Deserialize)]
pub struct Credential {
    pub id: Name,
    /// Patterns over the refs of the runs it reaches.
    pub serves: Vec<String>,
    /// Patterns over the refs it may spawn; every one when it serves every
    /// one and names none.
    #[serde(default)]
    pub spawns: Option<Vec<String>>,
    #[serde(default)]
    pub pools: Vec<String>,
    /// Labels a run must carry.
    #[serde(default)]
    pub scope: Option<Labels>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoorRun {
    pub director_ref: String,
    #[serde(default)]
    pub pool: Option<Name>,
    #[serde(default)]
    pub labels: Option<Labels>,
    pub head: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub executor_id: Name,
    pub lease: u64,
}

/// What the node knows of the run a call names.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct DoorFacts {
    #[serde(default)]
    pub run: Option<DoorRun>,
    #[serde(default)]
    pub holder: Option<Holder>,
    #[serde(default)]
    pub inbox: Vec<Value>,
}

/// A refusal as the binding answers it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DoorRefusal {
    pub status: u16,
    pub error: &'static str,
    pub detail: String,
}

fn refusal(status: u16, error: &'static str, detail: impl Into<String>) -> DoorRefusal {
    let detail = detail.into();
    DoorRefusal {
        status,
        error,
        detail,
    }
}

fn forbidden(detail: impl Into<String>) -> DoorRefusal {
    refusal(403, "forbidden", detail)
}

fn not_this_executor(detail: String) -> DoorRefusal {
    refusal(403, "not-this-executor", detail)
}

fn covers(patterns: &[String], name: &str) -> bool {
    patterns.iter().any(|pattern| match_name(pattern, name))
}

impl Credential {
    /// Whether the run is one the executor may see at all.
    pub fn reaches(&self, run: &DoorRun) -> bool {
        let placed = run
            .pool
            .as_ref()
            .is_none_or(|pool| self.pools.iter().any(|named| **named == **pool));
        let carries = |scope: &Labels| {
            let held = |(name, value)| {
                let mut labels = run.labels.iter().flat_map(Labels::iter);
                labels.any(|label| label == (name, value))
            };
            scope.iter().all(held)
        };
        covers(&self.serves, &run.director_ref) && placed && self.scope.as_ref().is_none_or(carries)
    }

    /// Whether it reaches every run there is, so one the node cannot
    /// describe too.
    pub fn reaches_every(&self) -> bool {
        self.serves.iter().any(|pattern| pattern == "*") && self.scope.is_none()
    }

    fn may_spawn(&self, director_ref: &str) -> bool {
        match &self.spawns {
            Some(spawns) => covers(spawns, director_ref),
            None => self.serves.iter().any(|pattern| pattern == "*"),
        }
    }

    fn holds(
        &self,
        run_id: &str,
        facts: &DoorFacts,
        lease: Option<u64>,
    ) -> Result<(), DoorRefusal> {
        let ours = facts
            .holder
            .as_ref()
            .filter(|held| held.executor_id == self.id);
        if ours.is_some_and(|held| lease.is_none_or(|lease| held.lease == lease)) {
            return Ok(());
        }
        let which = lease.map_or_else(String::new, |lease| format!(" with lease {lease}"));
        let detail = format!(
            "run {run_id} is not held by executor {}{which}: acquire its lease first",
            self.id
        );
        Err(refusal(409, "lease lost", detail))
    }
}

/// Whether the node lets `credential` make the call `operation` with
/// `body`, a request already read as the operation's shape.
pub fn admit(
    credential: &Credential,
    operation: &str,
    body: &Value,
    facts: &DoorFacts,
) -> Result<(), DoorRefusal> {
    if operation.starts_with("work.") {
        return Ok(());
    }
    let run_id = body["runId"].as_str().unwrap_or_default();
    let reached = match &facts.run {
        Some(run) => credential.reaches(run),
        None => credential.reaches_every(),
    };
    if !reached {
        return Err(refusal(404, "no such run", format!("no such run {run_id}")));
    }
    let lease = body["lease"].as_u64();
    match operation {
        "lease.acquire" if body["executorId"] != json!(credential.id) => {
            Err(not_this_executor(format!(
                "executor {id} acquires as {}: a credential acquires as its own id, {id}",
                body["executorId"],
                id = credential.id
            )))
        }
        "lease.release" if body["retire"] == true => Err(forbidden(
            "an executor retires no lease: an operator erases or deletes an ended run with POST /runs/:id/erase or DELETE /runs/:id",
        )),
        "lease.renew" | "lease.release" => {
            credential.holds(run_id, facts, Some(lease.unwrap_or_default()))
        }
        "log-store.append" => admit_append(credential, run_id, body, facts),
        "inbox.pull" | "inbox.ack" | "blobs.put" => credential.holds(run_id, facts, None),
        _ => Ok(()),
    }
}

fn admit_append(
    credential: &Credential,
    run_id: &str,
    body: &Value,
    facts: &DoorFacts,
) -> Result<(), DoorRefusal> {
    let none = Vec::new();
    let events = body["events"].as_array().unwrap_or(&none);
    let expected = body["expectedSeq"].as_u64().unwrap_or(0);
    let lease = body["lease"].as_u64().unwrap_or_default();
    if expected == 0 && !events.is_empty() {
        return Err(forbidden(
            "an executor starts no run: an operator starts it with POST /runs",
        ));
    }
    let place = |i: usize, event: &Value| {
        format!(
            "events[{i}] ({})",
            event["kind"].as_str().unwrap_or_default()
        )
    };
    for (i, event) in events.iter().enumerate() {
        admit_event(credential, &place(i, event), event, lease)?;
    }
    credential.holds(run_id, facts, Some(lease))?;
    let head = facts.run.as_ref().map_or(0, |run| run.head);
    // A retry of an append below the head is the store's to know.
    if events.is_empty() || expected < head {
        return Ok(());
    }
    if expected > head {
        return Err(refusal(409, "sequence conflict", format!(
            "run {run_id} is at seq {head}, and the append expects {expected}: read the log and append at its head"
        )));
    }
    for (i, event) in events.iter().enumerate() {
        admit_write(credential, &place(i, event), event, &facts.inbox)?;
    }
    Ok(())
}

/// What an event says of itself, whatever the run: who wrote it, and
/// nothing only the node writes.
fn admit_event(
    credential: &Credential,
    at: &str,
    event: &Value,
    lease: u64,
) -> Result<(), DoorRefusal> {
    if event["kind"] == "values.erased" {
        return Err(forbidden(format!("{at}: an executor erases nothing: the node records an erasure, which an operator orders with POST /runs/:id/erase")));
    }
    let code = event["data"]["error"]["code"].as_str();
    if event["kind"] == "run.failed" && code.is_some_and(|code| UNSERVED_CODES.contains(&code)) {
        return Err(forbidden(format!("{at}: an executor fails no run schedule-to-start-exceeded or unserved-after-start: the node gives those codes to a run whose work no executor took in time")));
    }
    let sealed: Vec<&str> = (["prev", "proof"].into_iter())
        .filter(|field| event.get(field).is_some())
        .collect();
    if !sealed.is_empty() {
        return Err(forbidden(format!(
            "{at} carries {}: the node seals its logs, so send events without prev or proof",
            sealed.join(" and ")
        )));
    }
    let (id, actor) = (&credential.id, &event["actor"]);
    if actor["executorId"] != json!(id) {
        return Err(not_this_executor(format!(
            "{at} names executor {}: executor {id} appends as {id}",
            actor["executorId"]
        )));
    }
    let event_id = event["id"].as_str().unwrap_or_default();
    if event_id.starts_with(NODE_IDS) {
        return Err(refusal(
            400,
            "bad request",
            format!("{at} has id {event_id}: an id beginning {NODE_IDS} is the node's to mint"),
        ));
    }
    if actor["lease"] != json!(lease) {
        return Err(forbidden(format!(
            "{at} names lease {}, and the append lease {lease}: an event names the lease it is appended under",
            actor["lease"]
        )));
    }
    Ok(())
}

/// What an event does at the head of its log: spawn a director the
/// credential covers, and record inputs only as the inbox holds them.
fn admit_write(
    credential: &Credential,
    at: &str,
    event: &Value,
    inbox: &[Value],
) -> Result<(), DoorRefusal> {
    let kind = event["kind"].as_str().unwrap_or_default();
    if kind == "child.spawned" {
        let director = event["data"]["directorRef"].as_str().unwrap_or_default();
        if !credential.may_spawn(director) {
            return Err(forbidden(format!(
                "{at} starts {director}, which executor {} may not spawn: give its credential spawns that cover {director}",
                credential.id
            )));
        }
        return Ok(());
    }
    let class = match classify(kind) {
        KindOf::Kernel(class) | KindOf::Module { class, .. } => class,
        KindOf::Unknown => return Ok(()),
    };
    if class != Class::Input {
        return Ok(());
    }
    let id = event["data"]["inputId"].as_str().unwrap_or_default();
    debug_assert!(InputId::new(id).is_ok(), "an input event has an input id");
    if kind == "input.refused" {
        let refused = &event["data"]["kind"];
        let named = |held: &Value| held["kind"] == *refused && held["data"]["inputId"] == id;
        if inbox.iter().any(named) {
            return Ok(());
        }
        return Err(forbidden(format!("{at} names input {id} ({refused}), which the run's inbox does not hold: refuse only an input as it was pulled")));
    }
    let Some(copy) = inbox.iter().find(|held| is_same_input(held, event)) else {
        return Err(forbidden(format!("{at} holds input {id}, which the run's inbox does not: append an input as it was pulled")));
    };
    let blobs = |carrier: &Value| carrier.get("blobs").cloned().unwrap_or(json!([]));
    if event["data"] == copy["data"] && blobs(event) == blobs(copy) {
        Ok(())
    } else {
        Err(forbidden(format!(
            "{at} is not input {id} as the run's inbox holds it: append an input as it was pulled"
        )))
    }
}
