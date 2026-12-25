//! A run's state: folded, judged event by event, and read.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::fixtures::{module, scoped};
use crate::corpus::{state_of, RunGiven};
use crate::json::to_json;
use crate::subject::{failed, read, refused, text, Shown, Subject};
use corbits_core::blobs::held::held_values;
use corbits_core::child::parent_of;
use corbits_core::event::decision::ValuePosition;
use corbits_core::event::shapes::{ContentBlock, ResultContent};
use corbits_core::event::{Event, Id, Issued, Op, Payload};
use corbits_core::hydrate::{hydrate, redact};
use corbits_core::modules::{read_run, Module, ReadRunError};
use corbits_core::ports::driven::PortContext;
use corbits_core::readers;
use corbits_core::report::{is_settled, run_report, WaitingOn};
use corbits_core::state::{fold, reduce, RunState, RunStatus};
use corbits_core::time::iso_ms;
use corbits_core::transition::validate_transition;

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("run.transition", transition),
    ("run.replay", replay),
    ("run.fold", folded),
    ("run.report", report),
    ("run.settled", settled),
    ("run.reader", reader),
    ("run.text-of", text_of),
    ("run.apply-decision", apply_decision),
    ("value.held", held),
    ("module.read", modules),
    ("port.hydrate", hydrated),
    ("port.redact", |given| {
        Ok(redact(op_of(given)?, given["output"].clone()).output)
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
    let report = run_report(&states[0], &tree, given.queued);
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

/// A turn, the blocks of one, or what a call resulted in.
fn text_of(given: &Value) -> Shown {
    let blocks = given.get("role").and(given.get("content"));
    let blocks = blocks.or(Some(given).filter(|given| given.is_array()));
    Ok(json!(match blocks {
        Some(blocks) => readers::blocks_text(&read::<Vec<ContentBlock>>(blocks)?),
        None => readers::result_text(&read::<ResultContent>(given)?),
    }))
}

fn apply_decision(given: &Value) -> Shown {
    let mut state = read::<RunGiven>(&given["run"])?.state()?;
    let draft = &given["draft"];
    let kind = text(draft, "kind")?;
    let decision = Payload::parse(kind, draft["data"].clone());
    let Payload::Decision(decision) = decision.map_err(|error| error.to_string())? else {
        return Err(format!("{kind} is no decision"));
    };
    corbits_core::director::apply_decision(&mut state, decision, &iso_ms(0));
    Ok(to_json(&state))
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
        Err(ReadRunError::Refused(error)) => return Ok(json!({ "error": error })),
        Err(ReadRunError::Module(_)) => return Ok(json!({ "threw": true })),
        Err(error) => return Err(error.to_string()),
    };
    let mut states = Map::new();
    for (name, module) in modules.into_iter().zip(&held) {
        match run.state.module(module.as_ref()) {
            Ok(state) => states.insert(name, state.into_owned()),
            Err(_) => return Ok(json!({ "threw": true })),
        };
    }
    Ok(json!({
        "state": run.state, "modules": states, "unknown": run.unknown, "absent": run.absent,
    }))
}

fn op_of(given: &Value) -> Result<Op, String> {
    let name = format!("{}.{}", text(given, "port")?, text(given, "op")?);
    Op::parse(&name).ok_or_else(|| format!("no op {name}"))
}

fn hydrated(given: &Value) -> Shown {
    let run: Option<RunGiven> = read(&given["run"])?;
    let envelopes: Option<HashMap<String, String>> = read(&given["envelopes"])?;
    let envelopes = envelopes.unwrap_or_default();
    let issued =
        Issued::from_json(op_of(given)?, &given["issued"]).map_err(|issues| issues.to_string())?;
    let state = state_of(run.as_ref())?;
    Ok(
        match hydrate(&state, &issued, |hash| envelopes.get(hash).cloned()) {
            Ok(input) => json!({ "input": input }),
            Err(failure) => {
                let mut shown = failed(&failure);
                shown["retryable"] = json!(failure.retryable == Some(true));
                shown
            }
        },
    )
}

fn transient(given: &Value) -> Shown {
    let redacted = redact(op_of(given)?, given["output"].clone());
    Ok(match redacted.sealed {
        Some(held) => json!({ "envelopes": [[held.hash, held.envelope]] }),
        None => json!({}),
    })
}

fn context(given: &Value) -> Shown {
    let state = read::<RunGiven>(&given["run"])?.state()?;
    let intent_id: Id = read(&given["intentId"])?;
    let context = PortContext::of(&state, intent_id).ok_or("the run has not started")?;
    Ok(to_json(&context))
}
