//! A run's state: folded, judged event by event, and read.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::fixtures::{module, scoped};
use super::{code_of, read, refused, state_of, RunGiven, Shown, Subject};
use crate::blobs::held::held_values;
use crate::child::parent_of;
use crate::event::decision::ValuePosition;
use crate::event::{Decision, Event, Id, Issued, Op};
use crate::hydrate::{hydrate, redact};
use crate::json::to_json;
use crate::modules::{read_run, Module, Unread};
use crate::ports::driven::PortContext;
use crate::readers;
use crate::report::{is_settled, run_report, WaitingOn};
use crate::state::{fold, reduce, RunState, RunStatus};
use crate::transition::validate_transition;

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("run.transition", transition),
    ("run.replay", replay),
    ("run.fold", folded),
    ("run.report", report),
    ("run.settled", settled),
    ("run.reader", reader),
    ("run.text-of", |given| Ok(json!(readers::text_of(given)))),
    ("run.apply-decision", apply_decision),
    ("value.held", held),
    ("module.read", modules),
    ("port.hydrate", hydrated),
    ("port.redact", |given| {
        Ok(redact(&op_name(given), given["output"].clone()).0)
    }),
    ("port.transient", transient),
    ("port.context", context),
];

fn transition(given: &Value) -> Shown {
    let events = read::<RunGiven>(given)?.events()?;
    let (last, before) = events
        .split_last()
        .ok_or("a transition row with no events")?;
    let mut state = RunState::default();
    for event in before {
        validate_transition(&state, event)
            .map_err(|refusal| format!("event {} is refused: {refusal}", event.seq))?;
        reduce(&mut state, event);
    }
    if let Err(refusal) = validate_transition(&state, last) {
        return Ok(refused(refusal.code()));
    }
    reduce(&mut state, last);
    Ok(to_json(&state))
}

fn replay(given: &Value) -> Shown {
    let events = read::<RunGiven>(given)?.events()?;
    let mut state = RunState::default();
    let step = |event: &Event| {
        let legal = validate_transition(&state, event).is_ok();
        reduce(&mut state, event);
        json!({ "seq": event.seq, "legal": legal, "state": state })
    };
    Ok(events.iter().map(step).collect::<Vec<_>>().into())
}

#[derive(Deserialize)]
struct FoldGiven {
    run: RunGiven,
    #[serde(default)]
    from: Option<usize>,
    #[serde(default)]
    views: Option<Vec<String>>,
}

fn folded(given: &Value) -> Shown {
    let FoldGiven { run, from, views } = read(given)?;
    let events = run.events()?;
    let (first, rest) = events.split_at(from.unwrap_or(0).min(events.len()));
    let whole = to_json(&fold(rest, Some(fold(first, None))));
    let Some(views) = views else {
        return Ok(whole);
    };
    let view = |view: String| {
        let held = whole[&view].clone();
        (view, held)
    };
    Ok(views.into_iter().map(view).collect::<Map<_, _>>().into())
}

#[derive(Deserialize)]
struct TreeGiven {
    run: RunGiven,
    #[serde(default)]
    reader: String,
    #[serde(default)]
    tree: Vec<RunGiven>,
    #[serde(default)]
    queued: bool,
}

impl TreeGiven {
    fn states(&self) -> Result<Vec<RunState>, String> {
        let runs = std::iter::once(&self.run).chain(&self.tree);
        runs.map(RunGiven::state).collect()
    }
}

fn report(given: &Value) -> Shown {
    let given: TreeGiven = read(given)?;
    let states = given.states()?;
    let tree: Vec<&RunState> = states.iter().collect();
    let report = run_report(&tree, given.queued);
    let mut shown = to_json(&report);
    shown["settled"] = json!(is_settled(report.status, report.waiting_on));
    Ok(shown)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettledGiven {
    status: RunStatus,
    #[serde(default)]
    waiting_on: Option<WaitingOn>,
}

fn settled(given: &Value) -> Shown {
    let SettledGiven { status, waiting_on } = read(given)?;
    Ok(json!(is_settled(status, waiting_on)))
}

fn reader(given: &Value) -> Shown {
    let given: TreeGiven = read(given)?;
    let events = given.run.events()?;
    let states = given.states()?;
    let state = &states[0];
    Ok(match given.reader.as_str() {
        "answers" => json!(readers::answers(&events)),
        "childrenToLookUp" => json!(readers::children_to_look_up(state)),
        "isTerminal" => json!(state.is_terminal()),
        "lastReply" => json!(readers::last_reply(state)),
        "openGates" => json!(readers::open_gates(&states)),
        "parentOf" => json!(parent_of(state)),
        "spawnOrder" => json!(readers::spawn_order(state)),
        "toolResults" => json!(readers::tool_results(state)),
        "totalUsage" => json!(readers::total_usage(state)),
        "treeUsage" => json!(readers::tree_usage(state)),
        other => return Err(format!("no reader {other}")),
    })
}

fn apply_decision(given: &Value) -> Shown {
    let state = read::<RunGiven>(&given["run"])?.state()?;
    let draft = &given["draft"];
    let kind = draft["kind"].as_str().unwrap_or_default();
    let decision = Decision::from_data(kind, draft["data"].clone())
        .ok_or_else(|| format!("{kind} is no decision"))?
        .map_err(|issues| issues.to_string())?;
    let next = crate::director::apply_decision(state, decision);
    Ok(to_json(&next))
}

#[derive(Deserialize)]
struct HeldGiven {
    run: RunGiven,
    #[serde(default)]
    through: Option<usize>,
    values: Vec<ValuePosition>,
}

fn held(given: &Value) -> Shown {
    let HeldGiven {
        run,
        through,
        values,
    } = read(given)?;
    let events = run.events()?;
    let through = through.unwrap_or(events.len()).min(events.len());
    Ok(json!(held_values(&events[..through], &values)))
}

#[derive(Deserialize)]
struct ModulesGiven {
    run: RunGiven,
    #[serde(default)]
    modules: Vec<String>,
}

fn modules(given: &Value) -> Shown {
    let ModulesGiven { run, modules } = read(given)?;
    let held = modules.iter().map(|name| module(name));
    let held: Vec<Box<dyn Module>> = held.collect::<Result<_, _>>()?;
    let run = match read_run(&run.values()?, &scoped(&held)) {
        Ok(read) => read,
        Err(Unread::Refused(error)) => return Ok(json!({ "error": error })),
        Err(Unread::Threw(_)) => return Ok(json!({ "threw": true })),
    };
    let mut states = Map::new();
    for (name, module) in modules.into_iter().zip(&held) {
        match run.state.module(module.as_ref()) {
            Ok(state) => states.insert(name, state),
            Err(_) => return Ok(json!({ "threw": true })),
        };
    }
    Ok(json!({
        "state": run.state, "modules": states, "unknown": run.unknown, "absent": run.absent,
    }))
}

fn op_name(given: &Value) -> String {
    let text = |key: &str| given[key].as_str().unwrap_or_default();
    format!("{}.{}", text("port"), text("op"))
}

fn hydrated(given: &Value) -> Shown {
    let run: Option<RunGiven> = read(&given["run"])?;
    let envelopes: Option<HashMap<String, String>> = read(&given["envelopes"])?;
    let envelopes = envelopes.unwrap_or_default();
    let name = op_name(given);
    let op = Op::parse(&name).ok_or_else(|| format!("no op {name}"))?;
    let issued =
        Issued::from_json(op, given["issued"].clone()).map_err(|issues| issues.to_string())?;
    let state = state_of(run.as_ref())?;
    Ok(match hydrate(&state, &issued, &envelopes) {
        Ok(input) => json!({ "input": input }),
        Err(failure) => {
            let mut shown = refused(code_of(&failure));
            shown["retryable"] = json!(failure.retryable == Some(true));
            shown
        }
    })
}

fn transient(given: &Value) -> Shown {
    let (_, envelope) = redact(&op_name(given), given["output"].clone());
    Ok(match envelope {
        Some(held) => json!({ "envelopes": [held] }),
        None => json!({}),
    })
}

fn context(given: &Value) -> Shown {
    let state = read::<RunGiven>(&given["run"])?.state()?;
    let intent_id: Id = read(&given["intentId"])?;
    let context = PortContext::of(&state, intent_id).ok_or("the run has not started")?;
    Ok(to_json(&context))
}
