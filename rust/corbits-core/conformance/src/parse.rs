//! What the parsers take: events, inputs, appends and every wire shape.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use serde_json::{json, Value};

use super::shapes;
use crate::subject::{read, refused, text, Shown, Subject};
use corbits_core::event::{event_issues, parse_event, parse_new_input, ParseError};
use corbits_core::integrity::chain_content;
use corbits_core::modules::{read_run, ReadRunError};
use corbits_core::ports::parse_append;

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("event.parse", event),
    ("event.issues", |given| Ok(json!(event_issues(given)))),
    ("shape.parse", shape),
    ("input.parse", |given| {
        Ok(verdict(parse_new_input(given["value"].clone()).is_ok()))
    }),
    ("log.parse-append", |given| {
        Ok(verdict(parse_append(&given["value"]).is_ok()))
    }),
    ("run.read", run),
    ("integrity.chain-content", |given| {
        Ok(chain_content(&given["event"]))
    }),
];

fn verdict(taken: bool) -> Value {
    if taken {
        json!("accepted")
    } else {
        refused("shape")
    }
}

fn event(given: &Value) -> Shown {
    Ok(match parse_event(given.clone()) {
        Ok(_) => json!("accepted"),
        Err(ParseError::UnsupportedFormat { .. }) => refused("unsupported-format"),
        Err(ParseError::UnknownKind(_)) => refused("unknown-kind"),
        Err(_) => refused("shape"),
    })
}

fn shape(given: &Value) -> Shown {
    let name = text(given, "shape")?;
    let checked = shapes::check(name, given["value"].clone());
    let checked = checked.ok_or_else(|| format!("no shape {name}"))?;
    Ok(verdict(checked.is_ok()))
}

fn run(given: &Value) -> Shown {
    let events: Vec<Value> = read(&given["events"])?;
    match read_run(&events, &[]) {
        Ok(_) => Ok(json!("read")),
        Err(ReadRunError::Refused(error)) => Ok(json!({ "error": error })),
        Err(error) => Err(error.to_string()),
    }
}
