//! The protocol's own tables, and what an HTTP hop and a registry do.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::fixtures::{module, scoped};
use super::{read, Shown, Subject};
use crate::blobs::spill::{MAX_EVENT_BYTES, SPILL_OVER_BYTES};
use crate::blobs::store::MAX_BLOB_BYTES;
use crate::commands::commands_problem;
use crate::director::{Cause, Command, Director, DirectorError, Directors, Resolver};
use crate::event::kind::{classify, Class, KindOf};
use crate::event::{Failure, FORMAT, MAX_DEPTH};
use crate::frames::{head_off, HEAD_LENGTH};
use crate::hex;
use crate::modules::Module;
use crate::node::operations::{route_of, OPERATIONS};
use crate::problems::{failure_of, problem_of, Problem};
use crate::state::{RunState, VIEW_NAMES};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("protocol.constants", constants),
    ("protocol.operations", |_| Ok(json!(OPERATIONS))),
    ("protocol.route", |given| {
        let operation = given["operation"].as_str().unwrap_or_default();
        Ok(json!(route_of(operation)))
    }),
    ("event.kind", kind),
    ("http.bytes", framed),
    ("http.problem", |given| {
        let (status, body) = problem_of(&read::<Failure>(&given["failure"])?);
        Ok(json!({ "status": status, "body": body }))
    }),
    ("http.failure", |given| {
        let problem: Problem = read(&given["problem"])?;
        Ok(json!(failure_of(read(&given["status"])?, &problem)))
    }),
    ("module.schema", |given| {
        let name = given["module"].as_str().unwrap_or_default();
        Ok(module(name)?.spec().schema())
    }),
    ("director.commands", commands),
    ("director.registry", registry),
];

fn constants(_: &Value) -> Shown {
    Ok(json!({
        "format": FORMAT,
        "maxDepth": MAX_DEPTH,
        "maxEventBytes": MAX_EVENT_BYTES,
        "maxBlobBytes": MAX_BLOB_BYTES,
        "spillOverBytes": SPILL_OVER_BYTES,
        "viewNames": VIEW_NAMES,
        "headLength": HEAD_LENGTH,
    }))
}

fn kind(given: &Value) -> Shown {
    let class = |class: Class| match class {
        Class::Decision => "decision",
        Class::Intent => "intent",
        Class::Outcome => "outcome",
        Class::Input => "input",
    };
    Ok(match classify(given["kind"].as_str().unwrap_or_default()) {
        KindOf::Kernel(of) => json!({ "type": "kernel", "class": class(of) }),
        KindOf::Module {
            class: of,
            module,
            name,
        } => json!({ "type": "module", "class": class(of), "module": module, "name": name }),
        KindOf::Unknown => json!({ "type": "unknown" }),
    })
}

fn framed(given: &Value) -> Shown {
    let head = super::values::bytes(&given["head"])?;
    let mut body = head.clone();
    body.extend(super::values::bytes(&given["bytes"])?);
    let chunk: usize = read(&given["chunk"])?;
    let (read, rest) =
        head_off(body.chunks(chunk), head.len()).ok_or("the body is shorter than its head")?;
    Ok(
        json!({ "body": hex::encode(&body), "head": hex::encode(&read), "rest": hex::encode(&rest) }),
    )
}

fn commands(given: &Value) -> Shown {
    let commands: Vec<Value> = read(&given["commands"])?;
    let names: Option<Vec<String>> = read(&given["modules"])?;
    let held = names.unwrap_or_default();
    let held = held.iter().map(|name| module(name));
    let held: Vec<Box<dyn Module>> = held.collect::<Result<_, _>>()?;
    Ok(
        match commands_problem(&commands, "the director", &scoped(&held)) {
            None => json!("accepted"),
            Some(why) => json!({ "why": why }),
        },
    )
}

/// A director as a row names it: a ref, a hash and those it reaches.
#[derive(Clone, Deserialize)]
struct Named {
    r#ref: String,
    hash: String,
    #[serde(default)]
    directors: Vec<Named>,
}

impl Director for Named {
    fn director_ref(&self) -> &str {
        &self.r#ref
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    fn directors(&self) -> Vec<Arc<dyn Director>> {
        let reached = self.directors.iter().cloned();
        reached.map(|named| Arc::new(named) as _).collect()
    }

    fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
        Ok(Vec::new())
    }
}

#[derive(Deserialize)]
struct Ask {
    r#ref: String,
    #[serde(default)]
    hash: Option<String>,
}

fn registry(given: &Value) -> Shown {
    let held = |key: &str| -> Result<Vec<Arc<dyn Director>>, String> {
        let named: Option<Vec<Named>> = read(&given[key])?;
        let named = named.unwrap_or_default().into_iter();
        Ok(named.map(|named| Arc::new(named) as _).collect())
    };
    let Ok(directors) = Directors::reaching(held("directors")?, held("previous")?) else {
        return Ok(json!({ "threw": true }));
    };
    let asks: Vec<Ask> = read(&given["asks"])?;
    let pick = |ask: Ask| {
        let found = directors.resolve(&ask.r#ref, ask.hash.as_deref());
        found.map(|director| director.hash().to_string())
    };
    Ok(json!(asks.into_iter().map(pick).collect::<Vec<_>>()))
}
