//! The rows' stdio contract: one JSON request a line, one answer a line.

use std::borrow::Cow;
use std::io::{BufRead, Write};
use std::panic::AssertUnwindSafe;

use serde_json::{json, Value};

use crate::subject::{Shown, Subject, IMPLEMENTATION};
use crate::{durable, log, node, parse, protocol, runs, values, workflow};
use corbits_core::event::FORMAT;

fn subjects() -> impl Iterator<Item = &'static (&'static str, Subject)> {
    [
        parse::SUBJECTS,
        runs::SUBJECTS,
        values::SUBJECTS,
        node::SUBJECTS,
        log::SUBJECTS,
        protocol::SUBJECTS,
        workflow::SUBJECTS,
        durable::SUBJECTS,
    ]
    .into_iter()
    .flatten()
}

/// Why a subject no part of this implementation answers is not served.
fn unserved(subject: &str) -> String {
    let family = subject.split('.').next().unwrap_or_default();
    match family {
        "sdk" | "kit" => "this implementation has no director SDK: a director here implements the Director trait".into(),
        "inference" | "messaging" | "access" => format!(
            "{subject} is an adapter's, and this implementation has only the protocol, an executor and memory stores"
        ),
        "party" => "requests between parties are an example's code, not the protocol's".into(),
        "runner" => "this implementation has no runner: its executor is asked executor.scenario".into(),
        "executor" => "ask the executor testee".into(),
        _ => format!("no subject {subject} here"),
    }
}

/// Answers a subject, or says why it is not served.
fn call(subject: &str, given: &Value) -> Result<Shown, String> {
    match subjects().find(|(name, _)| *name == subject) {
        Some((_, ask)) => Ok(ask(given)),
        None => Err(unserved(subject)),
    }
}

/// A line of JSON with U+FFFD for each surrogate that has no pair, which no
/// text of Rust's can hold and the runner's language can.
fn paired(line: &str) -> Cow<'_, str> {
    let unit = |at: usize| {
        let digits = line.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(digits, 16).ok()
    };
    let mut mended = String::new();
    let (mut from, mut at) = (0, 0);
    while let Some(found) = line[at..].find('\\') {
        at += found;
        match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => at += 12,
            Some(0xD800..=0xDFFF) => {
                mended += &line[from..at];
                mended += "\\ufffd";
                at += 6;
                from = at;
            }
            // Whatever is escaped is one byte: a `\\` hides the next one.
            _ => at += 2,
        }
    }
    if from == 0 {
        return Cow::Borrowed(line);
    }
    Cow::Owned(mended + &line[from..])
}

/// Answers every request of `input` in turn, until it ends.
pub(super) fn serve(
    input: impl BufRead,
    output: &mut impl Write,
    subjects: &[&str],
    mut call: impl FnMut(&str, &Value) -> Result<Shown, String>,
) -> std::io::Result<()> {
    let mut answer = |request: &Value| match request["op"].as_str().unwrap_or_default() {
        "hello" => json!({ "ok": {
            "format": FORMAT, "implementation": IMPLEMENTATION, "subjects": subjects,
        } }),
        "call" => {
            let subject = request["subject"].as_str().unwrap_or_default();
            // A subject that throws answers what no row can match, and the
            // process goes on to the next.
            let asked = AssertUnwindSafe(|| call(subject, &request["given"]));
            match std::panic::catch_unwind(asked) {
                Ok(Ok(Ok(answer))) => json!({ "answer": answer }),
                Ok(Ok(Err(thrown))) => json!({ "answer": { "thrown": thrown } }),
                Ok(Err(why)) => json!({ "unsupported": why }),
                Err(_) => json!({ "answer": { "thrown": "a panic" } }),
            }
        }
        op => json!({ "unsupported": format!("no op {op}") }),
    };
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let request: Value = serde_json::from_str(&paired(&line))?;
        let mut reply = answer(&request);
        reply["id"] = request["id"].clone();
        writeln!(output, "{reply}")?;
        output.flush()?;
    }
    Ok(())
}

pub fn serve_rows(input: impl BufRead, mut output: impl Write) -> std::io::Result<()> {
    let names: Vec<&str> = subjects().map(|(name, _)| *name).collect();
    serve(input, &mut output, &names, call)
}
