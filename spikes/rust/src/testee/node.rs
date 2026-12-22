//! What a node decides: its duties, its verdicts, and its door.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{code_of, read, refused, state_of, RunGiven, Shown, Subject};
use crate::blobs::spill::SPILL_OVER_BYTES;
use crate::child::{child_cancel, child_ended, timer_input};
use crate::event::decision::ValueRef;
use crate::event::input::ChildEnd;
use crate::event::{parse_new_event, Failure, Id, NewInput};
use crate::json::object;
use crate::node::accept::{accept_input, answer_input, cancel_input};
use crate::node::door::{admit, Credential, DoorFacts};
use crate::node::duties::{node_duties, push_plan, PushDuty};
use crate::node::erase::{
    delete_run, erase_run, erase_unnamed, erase_values, plan_values, Facts, Verdict,
};
use crate::node::fork::{check_values, prefix_of, value_blobs};
use crate::node::start::{first_verdict, FirstFacts, StartResult, Unfinished};
use crate::node::unserved::{unserved_verdict, Seen};
use crate::node::LeaseAnswer;

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("node.duties", duties),
    ("node.unserved", unserved),
    ("node.push-plan", plan),
    ("node.input", input),
    ("node.erase-run", |given| {
        let given: RemoveGiven = read(given)?;
        let run = given.run()?;
        let facts = given.facts(&run);
        let verdict = erase_run(&facts, given.principal.as_deref(), SPILL_OVER_BYTES);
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
        let by = given.principal.as_deref();
        Ok(shown(&match plan {
            Ok(plan) => erase_values(&facts, &plan, &given.values, &given.queued, by),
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
        let text = |key: &str| given[key].as_str().unwrap_or_default();
        let (gate, id) = (text("gateId"), text("inputId"));
        let state = state_of(run.as_ref())?;
        Ok(accepted(answer_input(&state, gate, &given["answer"], id)))
    }),
    ("input.cancel", |given| {
        let run: Option<RunGiven> = read(&given["run"])?;
        let text = |key: &str| given[key].as_str();
        let (reason, id) = (text("reason"), text("inputId"));
        let input = cancel_input(
            &state_of(run.as_ref())?,
            reason.unwrap_or_default(),
            text("principal"),
            None,
            id.unwrap_or_default(),
        );
        Ok(accepted(input))
    }),
];

fn accepted(input: Result<NewInput, Failure>) -> Value {
    match input {
        Ok(input) => json!({ "input": input }),
        Err(failure) => refused(code_of(&failure)),
    }
}

fn duties(given: &Value) -> Shown {
    let run = read::<RunGiven>(&given["run"])?.state()?;
    let runs: Option<HashMap<String, RunGiven>> = read(&given["runs"])?;
    let mut states = HashMap::new();
    for (id, run) in runs.unwrap_or_default() {
        states.insert(id, run.state()?);
    }
    let duties = node_duties(&run, |id| states.get(id)).map_err(|taken| taken.to_string())?;
    Ok(json!(duties))
}

fn unserved(given: &Value) -> Shown {
    let state = read::<RunGiven>(&given["run"])?.state()?;
    let seen: Seen = read(&given["seen"])?;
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
    Ok(json!(match given["of"].as_str().unwrap_or_default() {
        "timer" => timer_input(&id("timerId")?),
        "child-end" => {
            let child = given["childRunId"].as_str().unwrap_or_default();
            child_ended(child, &read::<ChildEnd>(&given["end"])?)
        }
        "child-cancel" => child_cancel(&id("parentRunId")?),
        other => return Err(format!("no input of {other}")),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveGiven {
    run_id: String,
    lease: LeaseAnswer,
    #[serde(default)]
    run: Option<RunGiven>,
    #[serde(default)]
    head: Option<u64>,
    #[serde(default)]
    principal: Option<String>,
    #[serde(default)]
    values: Vec<ValueRef>,
    #[serde(default)]
    queued: Vec<Value>,
}

impl RemoveGiven {
    fn run(&self) -> Result<Vec<crate::event::Event>, String> {
        self.run.as_ref().map_or(Ok(Vec::new()), RunGiven::events)
    }

    fn facts<'a>(&'a self, events: &'a [crate::event::Event]) -> Facts<'a> {
        Facts {
            run_id: &self.run_id,
            lease: self.lease,
            events,
            head: self.head,
        }
    }
}

fn shown(verdict: &Verdict) -> Value {
    let code = |failure: &Failure| json!({ "code": code_of(failure) });
    let calls = |calls: &Vec<_>| (!calls.is_empty()).then(|| json!(calls));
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
    Refused(String),
    Made(RunGiven),
}

fn first(given: &Value) -> Shown {
    let made = match read::<Option<First>>(&given["first"])? {
        None => None,
        Some(First::Refused(why)) => Some(Err(match why.as_str() {
            "too-large" => StartResult::TooLarge,
            _ => StartResult::BlobNotHeld,
        })),
        Some(First::Made(run)) => {
            let unplaced = |mut event: Value| {
                event.as_object_mut().map(|fields| fields.remove("seq"));
                parse_new_event(event).map_err(|error| error.to_string())
            };
            let events = run.values()?.into_iter().map(unplaced);
            Some(Ok(events.collect::<Result<_, _>>()?))
        }
    };
    let facts = FirstFacts {
        lease: read(&given["lease"])?,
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
    let held: Option<Vec<Option<u64>>> = read(&given["held"])?;
    // A cut is asked at any number; one that is no seq is at none.
    let through = given["through"].as_u64().unwrap_or(0);
    let cut = prefix_of(&log, through).and_then(|prefix| {
        let named = value_blobs(prefix).len();
        let mut sizes = held.unwrap_or_default();
        sizes.resize(named, None);
        check_values(&log, prefix, &sizes).map(|()| prefix.len())
    });
    Ok(match cut {
        Ok(copied) => json!({ "copied": copied }),
        Err(failure) => refused(code_of(&failure)),
    })
}

#[derive(Deserialize)]
struct DoorCall {
    operation: String,
    #[serde(default)]
    body: Value,
}

/// What changed while a held call waited: it is judged again.
#[derive(Deserialize)]
struct During {
    #[serde(default)]
    credential: Option<Credential>,
    #[serde(default)]
    facts: Option<DoorFacts>,
}

#[derive(Deserialize)]
struct DoorGiven {
    credential: Credential,
    call: DoorCall,
    facts: DoorFacts,
    #[serde(default)]
    during: Option<During>,
}

fn door(given: &Value) -> Shown {
    let DoorGiven {
        credential,
        call,
        facts,
        during,
    } = read(given)?;
    let judge = |credential: &Credential, facts: &DoorFacts| {
        admit(credential, &call.operation, &call.body, facts)
    };
    let again = |()| match &during {
        None => Ok(()),
        Some(during) => judge(
            during.credential.as_ref().unwrap_or(&credential),
            during.facts.as_ref().unwrap_or(&facts),
        ),
    };
    Ok(match judge(&credential, &facts).and_then(again) {
        Ok(()) => json!("accepted"),
        Err(refusal) => refused(refusal.error),
    })
}
