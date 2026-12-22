//! What the parsers take: events, inputs, appends and every wire shape.

// A subject that cannot throw has the type of those that can.
#![allow(clippy::unnecessary_wraps)]

use serde_json::{json, Value};

use super::{read, refused, Shown, Subject};
use crate::event::{event_issues, parse_event, parse_new_input, ParseError};
use crate::integrity::chain_content;
use crate::modules::{read_run, Unread};
use crate::ports::parse_append;
use crate::wire_shapes;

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
        Err(ParseError::Shape(_)) => refused("shape"),
    })
}

fn shape(given: &Value) -> Shown {
    let name = given["shape"].as_str().unwrap_or_default();
    let checked = wire_shapes::check(name, given["value"].clone());
    let checked = checked.ok_or_else(|| format!("no shape {name}"))?;
    Ok(verdict(checked.is_ok()))
}

fn run(given: &Value) -> Shown {
    let events: Vec<Value> = read(&given["events"])?;
    match read_run(&events, &[]) {
        Ok(_) => Ok(json!("read")),
        Err(Unread::Refused(error)) => Ok(json!({ "error": error })),
        Err(Unread::Threw(why)) => Err(why),
    }
}
