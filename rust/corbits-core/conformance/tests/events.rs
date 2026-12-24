mod support;

use corbits_core::event::{parse_event, Event, Id, ParseError};
use corbits_core::integrity::{verify_log, LogVerdict, Scheme};
use corbits_core::integrity_sha256::Sha256Scheme;
use serde_json::{json, Value};

/// `value` with each number in one spelling: a row may write `1.0` where an
/// event is written with `1`.
fn spelled(value: &Value) -> Value {
    match value {
        Value::Number(number) => json!(number.as_f64()),
        Value::Array(items) => items.iter().map(spelled).collect(),
        Value::Object(fields) => {
            let each = |(key, item): (&String, &Value)| (key.clone(), spelled(item));
            fields.iter().map(each).collect()
        }
        other => other.clone(),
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
        let (name, rules) = (&vector.name, &vector.rules);
        let event = parse_event(vector.given.clone())
            .unwrap_or_else(|error| panic!("{name} ({rules:?}): {error}"));
        let written = serde_json::to_value(&event).unwrap();
        assert_eq!(
            spelled(&written),
            spelled(&vector.given),
            "{name} ({rules:?})"
        );
    }
}

#[test]
fn every_parse_vector_is_answered_as_it_says() {
    for file in ["parse/valid.jsonl", "parse/refused.jsonl"] {
        let wrong = support::wrong_answers(file, |given| match parse_event(given.clone()) {
            Ok(_) => "accepted".into(),
            Err(ParseError::UnsupportedFormat { .. }) => support::refused("unsupported-format"),
            Err(ParseError::UnknownKind(_)) => support::refused("unknown-kind"),
            Err(_) => support::refused("shape"),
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

/// A run started with `number` in its payload.
fn holding(number: &str) -> String {
    let event = json!({
        "v": 1, "runId": "run-1", "seq": 1, "id": "e1", "at": "2026-11-24T10:00:00.000Z",
        "actor": { "executorId": "hub", "lease": 1 },
        "kind": "run.started",
        "data": { "directorRef": "agent", "trigger": { "type": "manual", "payload": "number" } }
    });
    event.to_string().replace("\"number\"", number)
}

#[test]
fn a_double_is_read_from_text_as_the_one_that_was_written() {
    for number in [
        "0.9073038322028689",
        "0.9856906946328695",
        "0.21291890726713458",
        "0.9259338926496359",
    ] {
        let event: Event = serde_json::from_str(&holding(number)).unwrap();
        let written = serde_json::to_string(&event).unwrap();
        assert!(written.contains(number), "{number}: {written}");
    }
}

#[tokio::test]
async fn a_sealed_log_is_whole_when_it_is_read_back() {
    let scheme = Sha256Scheme::default();
    let first: Event = serde_json::from_str(&holding("0.9856906946328695")).unwrap();
    let mut second = first.event.clone();
    second.id = Id::new("e2").unwrap();
    let sealed = scheme.seal(None, vec![first.event, second]).await.unwrap();
    let read_back = (1..).zip(sealed).map(|(seq, event)| Event { seq, event });
    let text = serde_json::to_string(&read_back.collect::<Vec<_>>()).unwrap();
    // The text a peer in another language wrote, not only our own reading.
    assert!(text.contains("0.9856906946328695"), "{text}");
    let read: Vec<Value> = serde_json::from_str(&text).unwrap();
    let verdict = verify_log(&read, &[&scheme], None);
    assert!(matches!(verdict, LogVerdict::Whole { .. }));
}
