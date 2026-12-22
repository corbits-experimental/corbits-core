mod support;

use interchange::event::{parse_event, ParseError};
use serde_json::{json, Value};

/// Parses `value`, then checks the event writes back to what it was:
/// exactly, or for a value whose integers are spelled `1.0`, to a value that
/// reads as the same event.
fn round_trips(value: &Value) -> Result<(), String> {
    let event = parse_event(value.clone()).map_err(|error| error.to_string())?;
    let written = serde_json::to_value(&event).unwrap();
    if written == *value || parse_event(written).is_ok_and(|again| again == event) {
        Ok(())
    } else {
        Err("writes back as another event".into())
    }
}

#[test]
fn every_golden_log_parses_and_writes_back_unchanged() {
    for (name, lines) in support::golden_logs() {
        for line in lines {
            let event = parse_event(line.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
            let written = serde_json::to_value(&event).unwrap();
            assert_eq!(written, line, "{name} seq {}", event.seq);
        }
    }
}

#[test]
fn every_valid_vector_parses_and_writes_back() {
    for vector in support::vectors("parse/valid.jsonl") {
        if let Err(problem) = round_trips(&vector.given) {
            panic!("{} ({:?}): {problem}", vector.name, vector.rules);
        }
    }
}

#[test]
fn every_parse_vector_is_answered_as_it_says() {
    for file in ["parse/valid.jsonl", "parse/refused.jsonl"] {
        let wrong = support::wrong_answers(file, |given| match parse_event(given.clone()) {
            Ok(_) => "accepted".into(),
            Err(ParseError::UnsupportedFormat { .. }) => support::refused("unsupported-format"),
            Err(ParseError::UnknownKind(_)) => support::refused("unknown-kind"),
            Err(ParseError::Shape(_)) => support::refused("shape"),
        });
        assert!(wrong.is_empty(), "{file}: {wrong:#?}");
    }
}

#[test]
fn says_which_format_it_reads() {
    let event = json!({
        "v": 2, "runId": "run-1", "seq": 1, "id": "e1", "at": "2026-11-24T10:00:00.000Z",
        "actor": { "executorId": "hub", "lease": 1 },
        "kind": "run.started",
        "data": { "directorRef": "agent", "trigger": { "type": "manual", "payload": null } }
    });
    let error = parse_event(event).unwrap_err();
    assert_eq!(
        error.to_string(),
        "seq 1: format 2, and this reader reads up to 1"
    );
}

#[test]
fn refuses_secret_material_in_the_log() {
    let seal = json!({
        "v": 1, "runId": "run-1", "seq": 5, "id": "e5", "at": "2026-11-24T10:00:00.000Z",
        "causationId": "e4", "actor": { "executorId": "x", "lease": 2 },
        "kind": "outcome.secrets.seal",
        "data": { "intentId": "seal-1", "result": { "ok": true, "output": { "envelopeHash": "h", "envelope": "secret" } } }
    });
    assert!(matches!(parse_event(seal), Err(ParseError::Shape(_))));
}
