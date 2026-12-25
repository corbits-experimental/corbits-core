//! What a node decides: its duties, its verdicts, and its door.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::corpus::{state_of, RunGiven};
use crate::json::object;
use crate::subject::{failed, read, refused, text, Shown, Subject};
use corbits_core::blobs::spill::SPILL_OVER_BYTES;
use corbits_core::blobs::store::Deleting;
use corbits_core::child::{child_cancel, child_end_input_id, timer_input};
use corbits_core::event::decision::ValueRef;
use corbits_core::event::input::ChildEnd;
use corbits_core::event::text::{Labels, Principal};
use corbits_core::event::{parse_new_event, Failure, Id, IsoTime, Name, NewInput};
use corbits_core::node::accept::{accept_input, answer_input, cancel_input};
use corbits_core::node::door::{admit, Credential, DoorFacts, DoorRefusal, DoorRun, ExecutorCall};
use corbits_core::node::duties::{node_duties, push_plan, PushDuty};
use corbits_core::node::erase::{
    delete_run, erase_run, erase_unnamed, plan_values, Facts, Reconcile, Verdict,
};
use corbits_core::node::fork::{check_values, prefix_of, value_blobs};
use corbits_core::node::start::{first_verdict, FirstFacts, FirstRefusal, Unfinished};
use corbits_core::node::unserved::{unserved_verdict, Seen, Waited};
use corbits_core::node::LeaseAnswer;
use corbits_core::ports::{AcquireRequest, AppendRequest, Holder, ReleaseRequest, RenewRequest};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("node.duties", duties),
    ("node.unserved", unserved),
    ("node.push-plan", plan),
    ("node.input", input),
    ("node.erase-run", |given| {
        let given: RemoveGiven = read(given)?;
        let run = given.run()?;
        let facts = given.facts(&run);
        let verdict = erase_run(&facts, given.principal.as_ref(), SPILL_OVER_BYTES);
        Ok(shown(&verdict))
    }),
    ("node.delete-run", |given| {
        let given: RemoveGiven = read(given)?;
        let run = given.run()?;
        Ok(shown(&delete_run(&given.facts(&run))))
    }),
    ("node.erase-unnamed", |given| {
        let given: RemoveGiven = read(given)?;
        let run = given.run()?;
        Ok(shown(&erase_unnamed(&given.facts(&run), &given.queued)))
    }),
    ("node.erase-values", |given| {
        let given: RemoveGiven = read(given)?;
        let run = given.run()?;
        let facts = given.facts(&run);
        let plan = plan_values(&facts, &given.values, SPILL_OVER_BYTES);
        let by = given.principal.as_ref();
        Ok(shown(&match plan {
            Ok(plan) => plan.verdict(Some(&given.queued), by),
            Err(refused) => refused.into(),
        }))
    }),
    ("node.first-append", first),
    ("node.fork-cut", cut),
    ("hub.executor-door", door),
    ("input.accept", |given| {
        let run: Option<RunGiven> = read(&given["run"])?;
        let state = state_of(run.as_ref())?;
        Ok(accepted(accept_input(&state, given["input"].clone())))
    }),
    ("input.answer", |given| {
        let run: Option<RunGiven> = read(&given["run"])?;
        let (gate, id) = (text(given, "gateId")?, text(given, "inputId")?);
        let state = state_of(run.as_ref())?;
        Ok(accepted(answer_input(&state, gate, &given["answer"], id)))
    }),
    ("input.cancel", |given| {
        let run: Option<RunGiven> = read(&given["run"])?;
        let input = cancel_input(
            &state_of(run.as_ref())?,
            text(given, "reason")?,
            given["principal"].as_str(),
            None,
            text(given, "inputId")?,
        );
        Ok(accepted(input))
    }),
];

fn accepted(input: Result<NewInput, Failure>) -> Value {
    match input {
        Ok(input) => json!({ "input": input }),
        Err(failure) => failed(&failure),
    }
}

fn duties(given: &Value) -> Shown {
    let run = read::<RunGiven>(&given["run"])?.state()?;
    let runs: Option<BTreeMap<String, RunGiven>> = read(&given["runs"])?;
    let mut states = BTreeMap::new();
    for (id, run) in runs.unwrap_or_default() {
        states.insert(id, run.state()?);
    }
    let duties = node_duties(&run, |id| states.get(id)).map_err(|taken| taken.to_string())?;
    Ok(json!(duties))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WaitedGiven {
    waited_ms: i64,
}

impl From<WaitedGiven> for Waited {
    fn from(given: WaitedGiven) -> Self {
        Self {
            waited_ms: given.waited_ms,
        }
    }
}

#[derive(Deserialize)]
struct SeenGiven {
    held: bool,
    abandoned: Option<WaitedGiven>,
    waiting: Option<WaitedGiven>,
    inputs: Option<Vec<NewInput>>,
}

fn unserved(given: &Value) -> Shown {
    let state = read::<RunGiven>(&given["run"])?.state()?;
    let seen: SeenGiven = read(&given["seen"])?;
    let seen = Seen {
        held: seen.held,
        abandoned: seen.abandoned.map(Waited::from),
        waiting: seen.waiting.map(Waited::from),
        inputs: seen.inputs,
    };
    let verdict = unserved_verdict(&state, &seen);
    let show = |event: &Value| {
        let data = &event["data"];
        let code = data.get("code").or_else(|| data.pointer("/error/code"));
        object([
            ("kind", Some(event["kind"].clone())),
            ("inputId", data.get("inputId").cloned()),
            ("code", code.cloned()),
        ])
    };
    let append: Vec<Value> = verdict.append.iter().map(show).collect();
    Ok(json!({ "append": append, "ack": verdict.ack }))
}

fn plan(given: &Value) -> Shown {
    let owed: Vec<PushDuty> = read(&given["owed"])?;
    Ok(json!(push_plan(owed, read(&given["now"])?)))
}

fn input(given: &Value) -> Shown {
    let id = |key: &str| read::<Id>(&given[key]);
    Ok(match text(given, "of")? {
        "timer" => json!(timer_input(&id("timerId")?)),
        "child-end" => {
            let child = text(given, "childRunId")?;
            let input_id = child_end_input_id(child);
            let end: ChildEnd = read(&given["end"])?;
            json!({
                "kind": "input.childEnded",
                "data": { "inputId": input_id, "childRunId": child, "end": end },
            })
        }
        "child-cancel" => json!(child_cancel(&id("parentRunId")?)),
        other => return Err(format!("no input of {other}")),
    })
}

/// How the lease answered, as a row says it.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LeaseGiven {
    Busy(#[allow(dead_code)] bool),
    Retired(#[allow(dead_code)] bool),
    Held(u64),
}

impl From<LeaseGiven> for LeaseAnswer {
    fn from(given: LeaseGiven) -> Self {
        match given {
            LeaseGiven::Busy(_) => Self::Busy,
            LeaseGiven::Retired(_) => Self::Retired,
            LeaseGiven::Held(lease) => Self::Held(lease),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveGiven {
    run_id: Id,
    lease: LeaseGiven,
    #[serde(default)]
    run: Option<RunGiven>,
    #[serde(default)]
    head: Option<u64>,
    #[serde(default)]
    principal: Option<Principal>,
    #[serde(default)]
    values: Vec<ValueRef>,
    #[serde(default)]
    queued: Vec<NewInput>,
}

impl RemoveGiven {
    fn run(&self) -> Result<Vec<corbits_core::event::Event>, String> {
        self.run.as_ref().map_or(Ok(Vec::new()), RunGiven::events)
    }

    fn facts<'a>(&'a self, events: &'a [corbits_core::event::Event]) -> Facts<'a> {
        Facts {
            run_id: &self.run_id,
            lease: self.lease.into(),
            events,
            head: self.head,
        }
    }
}

/// A call a verdict makes, as the rows spell it.
fn call(call: &Reconcile) -> Value {
    let op = match call {
        Reconcile::LeaseRetire => "lease.retire",
        Reconcile::InboxClose => "inbox.close",
        Reconcile::InboxDelete => "inbox.delete",
        Reconcile::BlobsClose => "blobs.close",
        Reconcile::BlobsDelete(Deleting::Only(ids)) => {
            return json!({ "op": "blobs.delete", "ids": ids })
        }
        Reconcile::BlobsDelete(Deleting::Except(ids)) => {
            return json!({ "op": "blobs.delete", "except": ids })
        }
        Reconcile::BlobsDelete(Deleting::All) => "blobs.delete",
        Reconcile::LogDelete => "logStore.delete",
    };
    json!({ "op": op })
}

fn shown(verdict: &Verdict) -> Value {
    let code = |failure: &Failure| json!({ "code": failure.code() });
    let calls = |calls: &[Reconcile]| {
        let shown: Vec<Value> = calls.iter().map(call).collect();
        (!shown.is_empty()).then(|| json!(shown))
    };
    let append = verdict.append.as_ref().map(|append| {
        json!({
            "expectedSeq": append.expected_seq,
            "events": append.events,
            "refused": code(&append.refused),
        })
    });
    object([
        ("refused", verdict.refused.as_ref().map(code)),
        ("before", calls(&verdict.before)),
        ("append", append),
        ("reconcile", calls(&verdict.reconcile)),
    ])
}

#[derive(Deserialize)]
#[serde(untagged)]
enum First {
    Refused(FirstRefused),
    Made(RunGiven),
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum FirstRefused {
    TooLarge,
    BlobNotHeld,
}

fn first(given: &Value) -> Shown {
    let made = match read::<Option<First>>(&given["first"])? {
        None => None,
        Some(First::Refused(why)) => Some(Err(match why {
            FirstRefused::TooLarge => FirstRefusal::TooLarge,
            FirstRefused::BlobNotHeld => FirstRefusal::BlobNotHeld,
        })),
        Some(First::Made(run)) => {
            let unplaced = |mut event: Value| {
                event
                    .as_object_mut()
                    .map(|fields| fields.shift_remove("seq"));
                parse_new_event(event).map_err(|error| error.to_string())
            };
            let events = run.values()?.into_iter().map(unplaced);
            Some(Ok(events.collect::<Result<_, _>>()?))
        }
    };
    let facts = FirstFacts {
        lease: read::<LeaseGiven>(&given["lease"])?.into(),
        fresh: read(&given["fresh"])?,
        first: made,
    };
    let verdict = first_verdict(facts, given["fork"] != true);
    let append = verdict.append.map(|events| {
        let ids: Vec<Id> = events.into_iter().map(|event| event.id).collect();
        json!({ "expectedSeq": 0, "events": ids, "refused": "busy", "conflict": "exists" })
    });
    let release = verdict.release.map(|unfinished| {
        json!({ "unfinished": match unfinished {
            Unfinished::Yes => json!(true),
            Unfinished::No => json!(false),
            Unfinished::IfLogged => json!("if-logged"),
        } })
    });
    Ok(object([
        ("answer", Some(json!(verdict.answer))),
        ("append", append),
        ("release", release),
    ]))
}

fn cut(given: &Value) -> Shown {
    let log = read::<RunGiven>(&given["run"])?.values()?;
    let run_id = log
        .first()
        .map_or(json!("run-1"), |event| event["runId"].clone());
    let run_id: Id = read(&run_id)?;
    let held: Option<Vec<Option<u64>>> = read(&given["held"])?;
    // A cut is asked at any number; one that is no seq is at none.
    let through = given["through"].as_u64().unwrap_or(0);
    let cut = prefix_of(&run_id, &log, through).and_then(|prefix| {
        let named = value_blobs(prefix).len();
        let mut sizes = held.unwrap_or_default();
        sizes.resize(named, None);
        check_values(&log, prefix, &sizes).map(|()| prefix.len())
    });
    Ok(match cut {
        Ok(copied) => json!({ "copied": copied }),
        Err(failure) => failed(&failure),
    })
}

#[derive(Deserialize)]
struct DoorCall {
    operation: String,
    #[serde(default)]
    body: Value,
}

/// A call's request read whole, or the run it names alone.
enum Asked {
    Append(AppendRequest),
    Acquire(AcquireRequest),
    Renew(RenewRequest),
    Release(ReleaseRequest),
    Work,
    Run(Id),
}

impl DoorCall {
    fn asked(&self) -> Result<Asked, String> {
        let body = &self.body;
        Ok(match self.operation.as_str() {
            "log-store.append" => Asked::Append(read(body)?),
            "lease.acquire" => Asked::Acquire(read(body)?),
            "lease.renew" => Asked::Renew(read(body)?),
            "lease.release" => Asked::Release(read(body)?),
            "work.identity" | "work.claim" => Asked::Work,
            _ => Asked::Run(read(&body["runId"])?),
        })
    }

    fn call<'a>(&self, asked: &'a Asked) -> Result<ExecutorCall<'a>, String> {
        Ok(match asked {
            Asked::Append(request) => ExecutorCall::Append(request),
            Asked::Acquire(request) => ExecutorCall::Acquire(request),
            Asked::Renew(request) => ExecutorCall::Renew(request),
            Asked::Release(request) => ExecutorCall::Release(request),
            Asked::Work if self.operation == "work.claim" => ExecutorCall::Claim,
            Asked::Work => ExecutorCall::Identity,
            Asked::Run(run_id) => match self.operation.as_str() {
                "log-store.read" => ExecutorCall::Read { run_id },
                "log-store.head" => ExecutorCall::Head { run_id },
                "inbox.pull" => ExecutorCall::Pull { run_id },
                "inbox.ack" => ExecutorCall::Ack { run_id },
                "blobs.put" => ExecutorCall::PutBlob { run_id },
                "blobs.get" => ExecutorCall::GetBlob { run_id },
                "blobs.stat" => ExecutorCall::StatBlobs { run_id },
                other => return Err(format!("no executor calls {other}")),
            },
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunFacts {
    director_ref: Name,
    pool: Option<Name>,
    labels: Option<Labels>,
    head: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HolderGiven {
    executor_id: Name,
    lease: u64,
    expires_at: IsoTime,
}

#[derive(Deserialize)]
struct FactsGiven {
    run: Option<RunFacts>,
    holder: Option<HolderGiven>,
    #[serde(default)]
    inbox: Vec<NewInput>,
}

impl From<FactsGiven> for DoorFacts {
    fn from(given: FactsGiven) -> Self {
        Self {
            run: given.run.map(|run| DoorRun {
                director_ref: run.director_ref,
                pool: run.pool,
                labels: run.labels,
                head: run.head,
            }),
            holder: given.holder.map(|holder| Holder {
                executor_id: holder.executor_id,
                lease: holder.lease,
                expires_at: holder.expires_at,
            }),
            inbox: given.inbox,
        }
    }
}

/// What changed while a held call waited: it is judged again.
#[derive(Deserialize)]
struct During {
    credential: Option<Credential>,
    facts: Option<FactsGiven>,
}

#[derive(Deserialize)]
struct DoorGiven {
    credential: Credential,
    call: DoorCall,
    facts: FactsGiven,
    during: Option<During>,
}

fn door(given: &Value) -> Shown {
    let given: DoorGiven = read(given)?;
    let asked = given.call.asked()?;
    let call = given.call.call(&asked)?;
    let facts = DoorFacts::from(given.facts);
    let again = |()| -> Result<(), DoorRefusal> {
        let Some(during) = given.during else {
            return Ok(());
        };
        let credential = during.credential.as_ref().unwrap_or(&given.credential);
        let facts = during.facts.map_or_else(|| facts.clone(), DoorFacts::from);
        admit(credential, call, &facts)
    };
    let judged = admit(&given.credential, call, &facts).and_then(again);
    Ok(match judged {
        Ok(()) => json!("accepted"),
        Err(refusal) => refused(refusal.kind.as_str()),
    })
}
