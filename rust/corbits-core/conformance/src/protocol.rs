//! The protocol's own tables, and what an HTTP hop and a registry do.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use std::sync::Arc;

use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};

use super::fixtures::{module, scoped};
use crate::subject::{read, text, Shown, Subject};
use corbits_core::blobs::spill::{MAX_EVENT_BYTES, SPILL_OVER_BYTES};
use corbits_core::blobs::store::MAX_BLOB_BYTES;
use corbits_core::commands::check_written;
use corbits_core::director::{Cause, Command, Director, DirectorError, Directors, Resolver};
use corbits_core::event::kind::{classify, Class, KindOf};
use corbits_core::event::{Failure, FORMAT, MAX_DEPTH};
use corbits_core::frames::{head_off, HEAD_LENGTH};
use corbits_core::hex;
use corbits_core::modules::Module;
use corbits_core::node::operations::{route_of, OPERATIONS};
use corbits_core::problems::{failure_of, problem_of, Problem};
use corbits_core::state::{RunState, ViewName};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("protocol.constants", constants),
    ("protocol.operations", |_| Ok(json!(OPERATIONS))),
    ("protocol.route", |given| {
        Ok(json!(route_of(text(given, "operation")?)))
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
        Ok(module(text(given, "module")?)?.spec().schema())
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
        "viewNames": ViewName::ALL,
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
    Ok(match classify(text(given, "kind")?) {
        KindOf::Kernel(of) => json!({ "type": "kernel", "class": class(of) }),
        KindOf::Module {
            class: of,
            module,
            name,
        } => json!({ "type": "module", "class": class(of), "module": module, "name": name }),
        _ => json!({ "type": "unknown" }),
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
        match check_written(&commands, "the director", &scoped(&held)) {
            Ok(()) => json!("accepted"),
            Err(why) => json!({ "why": why.to_string() }),
        },
    )
}

/// A director as a row names it: a ref, a hash and those it reaches.
#[derive(Deserialize)]
struct Named {
    r#ref: String,
    hash: String,
    #[serde(default, deserialize_with = "directors")]
    directors: Vec<Arc<dyn Director>>,
}

fn directors<'de, D: Deserializer<'de>>(named: D) -> Result<Vec<Arc<dyn Director>>, D::Error> {
    let named = Option::<Vec<Named>>::deserialize(named)?;
    let named = named.unwrap_or_default().into_iter();
    Ok(named.map(|named| Arc::new(named) as _).collect())
}

impl Director for Named {
    fn director_ref(&self) -> &str {
        &self.r#ref
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.directors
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
    let held = |key: &str| directors(given[key].clone()).map_err(|error| error.to_string());
    let (current, previous) = (held("directors")?, held("previous")?);
    let built = Directors::new(current).and_then(|held| held.with_previous(previous));
    let Ok(directors) = built else {
        return Ok(json!({ "threw": true }));
    };
    let asks: Vec<Ask> = read(&given["asks"])?;
    let pick = |ask: Ask| {
        let found = directors.resolve(&ask.r#ref, ask.hash.as_deref());
        found.map(|director| director.hash().to_string())
    };
    Ok(json!(asks.into_iter().map(pick).collect::<Vec<_>>()))
}
