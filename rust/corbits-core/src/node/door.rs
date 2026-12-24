//! The executor door (§4.6): what a node lets a remote executor do of its
//! ports, by its credential and what the node knows of the run.

use serde::Deserialize;

use super::unserved::UNSERVED_CODES;
use crate::blobs::entries;
use crate::child::NODE_IDS;
use crate::event::number::read_integers;
use crate::event::shapes::{present, BlobEntry, Blobs};
use crate::event::text::Labels;
use crate::event::{Decision, Id, Input, Name, NewEvent, NewInput, Payload};
use crate::name::NamePattern;
use crate::ports::{AcquireRequest, AppendRequest, Holder, ReleaseRequest, RenewRequest};

/// Why a credential cannot be taken.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum CredentialError {
    /// It serves nothing.
    #[error(
        "executor {0} needs serves: list the directors whose runs it runs, or \"*\" for every one"
    )]
    ServesNothing(Name),
}

/// What an executor proved itself to be, and what it may touch.
///
/// Give each executor an id of its own, and none the name its
/// [`Node`](super::Node) acts under: the log tells the two apart by it.
///
/// Read from configuration, `{ id, serves, spawns?, pools?, scope? }`, any
/// other key is refused, since a misspelt restriction would be none at all,
/// and so is a null.
/// So split off whatever a configuration keeps beside it, a token or its
/// digest, before reading the rest as a credential. An entry of `pools` is
/// a pool's own name, so a pattern there names none.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "WireCredential")]
pub struct Credential {
    id: Name,
    serves: Vec<NamePattern>,
    spawns: Option<Vec<NamePattern>>,
    pools: Vec<String>,
    scope: Option<Labels>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireCredential {
    id: Name,
    serves: Vec<NamePattern>,
    #[serde(default, deserialize_with = "present")]
    spawns: Option<Vec<NamePattern>>,
    #[serde(default)]
    pools: Vec<String>,
    #[serde(default, deserialize_with = "present")]
    scope: Option<Labels>,
}

impl TryFrom<WireCredential> for Credential {
    type Error = CredentialError;

    fn try_from(wire: WireCredential) -> Result<Self, Self::Error> {
        let made = Self::new(wire.id, wire.serves)?;
        Ok(Self {
            spawns: wire.spawns,
            pools: wire.pools,
            scope: wire.scope,
            ..made
        })
    }
}

/// A run as its `run.started` names it, and its log's head.
#[derive(Clone, Debug)]
pub struct DoorRun {
    /// The director it runs.
    pub director_ref: Name,
    /// The pool it is placed in, when it names one.
    pub pool: Option<Name>,
    /// Its labels.
    pub labels: Option<Labels>,
    /// The seq of its last event.
    pub head: u64,
}

/// What the node knows of the run a call names.
#[derive(Clone, Debug, Default)]
pub struct DoorFacts {
    /// The run, or `None` for one with no log.
    pub run: Option<DoorRun>,
    /// Who holds its lease now.
    pub holder: Option<Holder>,
    /// The inputs its inbox holds, read when an append writes any.
    pub inbox: Vec<NewInput>,
}

/// A call an executor makes of a node's ports, its request already read. A
/// node's own operations are none of these, so a server that routes one by
/// name has nothing to ask [`admit`] about and answers that there is no such
/// operation.
#[derive(Clone, Copy, Debug)]
#[non_exhaustive]
pub enum ExecutorCall<'a> {
    /// `log-store.append`
    Append(&'a AppendRequest),
    /// `log-store.read`
    Read {
        /// The run read.
        run_id: &'a Id,
    },
    /// `log-store.head`
    Head {
        /// The run asked about.
        run_id: &'a Id,
    },
    /// `lease.acquire`
    Acquire(&'a AcquireRequest),
    /// `lease.renew`
    Renew(&'a RenewRequest),
    /// `lease.release`
    Release(&'a ReleaseRequest),
    /// `inbox.pull`
    Pull {
        /// The run whose inputs are pulled.
        run_id: &'a Id,
    },
    /// `inbox.ack`
    Ack {
        /// The run whose inputs are acked.
        run_id: &'a Id,
    },
    /// `blobs.put`
    PutBlob {
        /// The run that is to hold the blob.
        run_id: &'a Id,
    },
    /// `blobs.get`
    GetBlob {
        /// The run that holds the blob.
        run_id: &'a Id,
    },
    /// `blobs.stat`
    StatBlobs {
        /// The run that holds the blobs.
        run_id: &'a Id,
    },
    /// `work.identity`
    Identity,
    /// `work.claim`
    Claim,
}

impl<'a> ExecutorCall<'a> {
    /// The run the call names: none for `work`'s, whose claim offers only
    /// what the credential reaches.
    pub fn run_id(&self) -> Option<&'a Id> {
        match *self {
            Self::Append(request) => Some(&request.run_id),
            Self::Acquire(request) => Some(&request.run_id),
            Self::Renew(request) => Some(&request.run_id),
            Self::Release(request) => Some(&request.run_id),
            Self::Read { run_id }
            | Self::Head { run_id }
            | Self::Pull { run_id }
            | Self::Ack { run_id }
            | Self::PutBlob { run_id }
            | Self::GetBlob { run_id }
            | Self::StatBlobs { run_id } => Some(run_id),
            Self::Identity | Self::Claim => None,
        }
    }
}

/// What kind of refusal a [`DoorRefusal`] is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum DoorRefusalKind {
    /// The credential does not reach the run, or there is none.
    NoSuchRun,
    /// The call is not the executor's to make.
    Forbidden,
    /// It acts as another executor than its credential names.
    NotThisExecutor,
    /// It does not hold the run's lease. A node answers an append, a renew
    /// and a release so as those ports answer it, `LeaseLost`.
    LeaseLost,
    /// The append expects another head. A node answers it as the log store
    /// does, `SequenceConflict`.
    SequenceConflict,
    /// The request is malformed.
    BadRequest,
}

impl DoorRefusalKind {
    /// The HTTP status it is answered with.
    pub fn status(self) -> u16 {
        match self {
            Self::BadRequest => 400,
            Self::Forbidden | Self::NotThisExecutor => 403,
            Self::NoSuchRun => 404,
            Self::LeaseLost | Self::SequenceConflict => 409,
        }
    }

    /// The `error` a problem body names it by.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoSuchRun => "no such run",
            Self::Forbidden => "forbidden",
            Self::NotThisExecutor => "not-this-executor",
            Self::LeaseLost => "lease lost",
            Self::SequenceConflict => "sequence conflict",
            Self::BadRequest => "bad request",
        }
    }
}

/// Why a call is refused, and in `detail` what to change. It holds no
/// secret.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{detail}")]
pub struct DoorRefusal {
    /// What kind of refusal it is.
    pub kind: DoorRefusalKind,
    /// What was wrong with the call, in words.
    pub detail: String,
}

fn refusal(kind: DoorRefusalKind, detail: impl Into<String>) -> DoorRefusal {
    let detail = detail.into();
    DoorRefusal { kind, detail }
}

fn forbidden(detail: impl Into<String>) -> DoorRefusal {
    refusal(DoorRefusalKind::Forbidden, detail)
}

fn not_this_executor(detail: String) -> DoorRefusal {
    refusal(DoorRefusalKind::NotThisExecutor, detail)
}

fn is_every(pattern: &NamePattern) -> bool {
    pattern.as_str() == "*"
}

fn covers(patterns: &[NamePattern], name: &Name) -> bool {
    patterns.iter().any(|pattern| pattern.covers(name))
}

impl Credential {
    /// A credential for the runs of the directors `serves` covers. It
    /// spawns every ref when it serves every one and none otherwise, takes
    /// no run placed in a pool, and reaches runs whatever their labels.
    ///
    /// # Errors
    ///
    /// When `serves` is empty.
    pub fn new(id: Name, serves: Vec<NamePattern>) -> Result<Self, CredentialError> {
        if serves.is_empty() {
            return Err(CredentialError::ServesNothing(id));
        }
        Ok(Self {
            id,
            serves,
            spawns: None,
            pools: Vec::new(),
            scope: None,
        })
    }

    /// Its runs may spawn only the refs `spawns` covers.
    #[must_use]
    pub fn spawning(mut self, spawns: Vec<NamePattern>) -> Self {
        self.spawns = Some(spawns);
        self
    }

    /// It takes the runs placed in these pools too, each by its own name.
    #[must_use]
    pub fn in_pools(mut self, pools: &[Name]) -> Self {
        self.pools = pools.iter().map(ToString::to_string).collect();
        self
    }

    /// It reaches only runs that carry every one of these labels.
    #[must_use]
    pub fn scoped(mut self, scope: Labels) -> Self {
        self.scope = Some(scope);
        self
    }

    /// The executor it is of, the actor of every event it appends.
    pub fn id(&self) -> &Name {
        &self.id
    }

    /// Whether the run is one the executor may see at all.
    pub fn reaches(&self, run: &DoorRun) -> bool {
        let placed =
            (run.pool.as_ref()).is_none_or(|pool| self.pools.iter().any(|named| *named == **pool));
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
        self.serves.iter().any(is_every) && self.scope.is_none()
    }

    fn may_spawn(&self, director_ref: &Name) -> bool {
        match &self.spawns {
            Some(spawns) => covers(spawns, director_ref),
            None => self.serves.iter().any(is_every),
        }
    }

    fn holds(&self, run_id: &Id, facts: &DoorFacts, lease: Option<u64>) -> Result<(), DoorRefusal> {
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
        Err(refusal(DoorRefusalKind::LeaseLost, detail))
    }
}

/// Whether the node lets `credential` make `call`. A call that waited is
/// judged again before it is answered, by what the node knows by then.
///
/// # Errors
///
/// Why it does not: whether it reaches the run is judged first, then who
/// it acts as, then the lease, then what an append writes.
pub fn admit(
    credential: &Credential,
    call: ExecutorCall<'_>,
    facts: &DoorFacts,
) -> Result<(), DoorRefusal> {
    let Some(run_id) = call.run_id() else {
        return Ok(());
    };
    let reached = match &facts.run {
        Some(run) => credential.reaches(run),
        None => credential.reaches_every(),
    };
    if !reached {
        return Err(refusal(
            DoorRefusalKind::NoSuchRun,
            format!("no such run {run_id}"),
        ));
    }
    match call {
        ExecutorCall::Acquire(request) if request.executor_id != credential.id => {
            Err(not_this_executor(format!(
                "executor {id} acquires as {}: a credential acquires as its own id, {id}",
                request.executor_id,
                id = credential.id
            )))
        }
        ExecutorCall::Release(request) if request.retire => Err(forbidden(
            "an executor retires no lease: an operator erases or deletes an ended run with POST /runs/:id/erase or DELETE /runs/:id",
        )),
        ExecutorCall::Renew(request) => credential.holds(run_id, facts, Some(request.lease)),
        ExecutorCall::Release(request) => credential.holds(run_id, facts, Some(request.lease)),
        ExecutorCall::Append(request) => admit_append(credential, request, facts),
        ExecutorCall::Pull { .. } | ExecutorCall::Ack { .. } | ExecutorCall::PutBlob { .. } => {
            credential.holds(run_id, facts, None)
        }
        ExecutorCall::Acquire(_)
        | ExecutorCall::Read { .. }
        | ExecutorCall::Head { .. }
        | ExecutorCall::GetBlob { .. }
        | ExecutorCall::StatBlobs { .. }
        | ExecutorCall::Identity
        | ExecutorCall::Claim => Ok(()),
    }
}

fn admit_append(
    credential: &Credential,
    request: &AppendRequest,
    facts: &DoorFacts,
) -> Result<(), DoorRefusal> {
    let AppendRequest {
        run_id,
        lease,
        events,
        ..
    } = request;
    let expected = request.expected_seq.unwrap_or(0);
    if expected == 0 && !events.is_empty() {
        return Err(forbidden(
            "an executor starts no run: an operator starts it with POST /runs",
        ));
    }
    let place = |i: usize, event: &NewEvent| format!("events[{i}] ({})", event.payload.kind());
    for (i, event) in events.iter().enumerate() {
        let at = place(i, event);
        admit_event(credential, &at, event, *lease)?;
        if event.run_id != *run_id {
            let detail = format!("{at} is of run {}, not {run_id}", event.run_id);
            return Err(refusal(DoorRefusalKind::BadRequest, detail));
        }
    }
    credential.holds(run_id, facts, Some(*lease))?;
    let head = facts.run.as_ref().map_or(0, |run| run.head);
    // A retry of an append below the head is the store's to know.
    if events.is_empty() || expected < head {
        return Ok(());
    }
    if expected > head {
        return Err(refusal(DoorRefusalKind::SequenceConflict, format!(
            "run {run_id} is at seq {head}, and the append expects {expected}: read the log and append at its head"
        )));
    }
    for (i, event) in events.iter().enumerate() {
        admit_write(credential, &place(i, event), event, &facts.inbox)?;
    }
    Ok(())
}

/// Whether the event fails the run as only the node does.
fn unserved(payload: &Payload) -> bool {
    let Payload::Decision(Decision::RunFailed(failed)) = payload else {
        return false;
    };
    let code = failed.error.code();
    code.is_some_and(|code| UNSERVED_CODES.contains(&code))
}

/// What an event says of itself, whatever the run: who wrote it, and
/// nothing only the node writes.
fn admit_event(
    credential: &Credential,
    at: &str,
    event: &NewEvent,
    lease: u64,
) -> Result<(), DoorRefusal> {
    if matches!(event.payload, Payload::Decision(Decision::ValuesErased(_))) {
        return Err(forbidden(format!("{at}: an executor erases nothing: the node records an erasure, which an operator orders with POST /runs/:id/erase")));
    }
    if unserved(&event.payload) {
        return Err(forbidden(format!("{at}: an executor fails no run schedule-to-start-exceeded or unserved-after-start: the node gives those codes to a run whose work no executor took in time")));
    }
    let sealed = [
        event.prev.as_ref().map(|_| "prev"),
        event.proof.as_ref().map(|_| "proof"),
    ];
    let sealed: Vec<&str> = sealed.into_iter().flatten().collect();
    if !sealed.is_empty() {
        return Err(forbidden(format!(
            "{at} carries {}: the node seals its logs, so send events without prev or proof",
            sealed.join(" and ")
        )));
    }
    let (id, actor) = (&credential.id, &event.actor);
    if actor.executor_id != *id {
        return Err(not_this_executor(format!(
            "{at} names executor {}: executor {id} appends as {id}",
            actor.executor_id
        )));
    }
    if event.id.starts_with(NODE_IDS) {
        let detail = format!(
            "{at} has id {}: an id beginning {NODE_IDS} is the node's to mint",
            event.id
        );
        return Err(refusal(DoorRefusalKind::BadRequest, detail));
    }
    if actor.lease.get() != lease {
        return Err(forbidden(format!(
            "{at} names lease {}, and the append lease {lease}: an event names the lease it is appended under",
            actor.lease
        )));
    }
    Ok(())
}

/// Whether `event` is the input as the inbox holds it, however the copy
/// spells its numbers.
fn is_copy(event: &NewEvent, copy: &NewInput) -> bool {
    if !copy.payload().is_ok_and(|payload| payload == event.payload) {
        return false;
    }
    let mut held = copy.as_value().clone();
    read_integers(&mut held);
    let blobs: &[BlobEntry] = event.blobs.as_ref().map_or(&[], Blobs::as_slice);
    entries(&held) == blobs
}

/// What an event does at the head of its log: spawn a director the
/// credential covers, and record inputs only as the inbox holds them.
fn admit_write(
    credential: &Credential,
    at: &str,
    event: &NewEvent,
    inbox: &[NewInput],
) -> Result<(), DoorRefusal> {
    if let Payload::Decision(Decision::ChildSpawned(child)) = &event.payload {
        let director = &child.director_ref;
        if !credential.may_spawn(director) {
            return Err(forbidden(format!(
                "{at} starts {director}, which executor {} may not spawn: give its credential spawns that cover {director}",
                credential.id
            )));
        }
        return Ok(());
    }
    let Some(id) = event.payload.input_id() else {
        return Ok(());
    };
    if let Payload::Input(Input::Refused(refused)) = &event.payload {
        let kind = &refused.kind;
        let named = |held: &NewInput| held.kind() == kind && held.input_id() == id;
        if inbox.iter().any(named) {
            return Ok(());
        }
        return Err(forbidden(format!("{at} names input {id} ({kind}), which the run's inbox does not hold: refuse only an input as it was pulled")));
    }
    let kind = event.payload.kind();
    let same = |held: &&NewInput| held.kind() == kind && held.input_id() == id;
    let Some(copy) = inbox.iter().find(same) else {
        return Err(forbidden(format!("{at} holds input {id}, which the run's inbox does not: append an input as it was pulled")));
    };
    if is_copy(event, copy) {
        Ok(())
    } else {
        Err(forbidden(format!(
            "{at} is not input {id} as the run's inbox holds it: append an input as it was pulled"
        )))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::event::IsoTime;

    fn credential(value: Value) -> Result<Credential, serde_json::Error> {
        serde_json::from_value(value)
    }

    fn facts(inbox: Vec<NewInput>) -> DoorFacts {
        DoorFacts {
            run: Some(DoorRun {
                director_ref: Name::new("demo").unwrap(),
                pool: None,
                labels: None,
                head: 1,
            }),
            holder: Some(Holder {
                executor_id: Name::new("a").unwrap(),
                lease: 2,
                expires_at: IsoTime::new("2026-01-01T00:00:00.000Z").unwrap(),
            }),
            inbox,
        }
    }

    fn append(event_run: &str, payload: &Value) -> AppendRequest {
        let event = json!({
            "v": 1, "runId": event_run, "id": "e2", "at": "2026-01-01T00:00:00.000Z",
            "actor": { "executorId": "a", "lease": 2 }, "kind": "input.signal",
            "data": {
                "inputId": "i1", "signalName": "paid", "signalId": "i1", "payload": payload,
            },
        });
        AppendRequest {
            run_id: Id::new("run-1").unwrap(),
            expected_seq: Some(1),
            lease: 2,
            events: vec![serde_json::from_value(event).unwrap()],
        }
    }

    #[test]
    fn a_credential_read_wrong_is_refused_not_widened() {
        assert!(credential(json!({ "id": "a", "serves": ["demo"] })).is_ok());
        for wrong in [
            json!({ "id": "a", "serves": ["*"], "scpoe": { "tenant": "acme" } }),
            json!({ "id": "a", "serves": ["*"], "token": "secret" }),
            json!({ "id": "a", "serves": [] }),
            json!({ "id": "a", "serves": ["Demo/*x"] }),
            json!({ "id": "a", "serves": ["*"], "spawns": ["demo/*/x"] }),
            json!({ "id": "a", "serves": ["*"], "spawns": null }),
            json!({ "id": "a", "serves": ["*"], "scope": null }),
        ] {
            assert!(credential(wrong.clone()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn an_input_queued_as_1_0_is_the_one_appended_as_1() {
        let known = credential(json!({ "id": "a", "serves": ["demo"] })).unwrap();
        let queued = r#"{"kind":"input.signal","data":{"inputId":"i1","signalName":"paid",
            "signalId":"i1","payload":{"amount":1.0}}}"#;
        let facts = facts(vec![serde_json::from_str(queued).unwrap()]);
        let asked = |request| admit(&known, ExecutorCall::Append(&request), &facts);
        assert_eq!(asked(append("run-1", &json!({ "amount": 1.0 }))), Ok(()));
        let other = asked(append("run-1", &json!({ "amount": 2 }))).unwrap_err();
        assert_eq!(other.kind, DoorRefusalKind::Forbidden);
        let elsewhere = asked(append("run-2", &json!({ "amount": 1 }))).unwrap_err();
        assert_eq!(elsewhere.kind, DoorRefusalKind::BadRequest);
    }
}
