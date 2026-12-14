mod support;

use interchange::event::parse_event;
use interchange::state::{reduce, RunState};
use interchange::transition::{validate_transition, Refusal};
use serde_json::Value;

/// Folds `lines` through the validator, returning the state after the
/// events it accepted and the refusal of the first it did not.
fn judge(name: &str, lines: &[Value]) -> (RunState, Option<Refusal>) {
    let mut state = RunState::default();
    for line in lines {
        let event = parse_event(line.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        if let Err(refusal) = validate_transition(&state, &event) {
            return (state, Some(refusal));
        }
        reduce(&mut state, &event);
    }
    (state, None)
}

#[test]
fn every_golden_log_is_valid_event_by_event() {
    for (name, lines) in support::golden_logs() {
        if let (_, Some(refusal)) = judge(&name, &lines) {
            panic!("{name}: {refusal}");
        }
    }
}

/// The last event's refusal code, or the whole state after it; every
/// earlier event must be accepted.
fn answer(given: &Value) -> Value {
    let lines = support::transition_events(given);
    let (state, refusal) = judge("a transition row", &lines);
    match refusal {
        None => serde_json::to_value(&state).unwrap(),
        Some(refusal) if state.head + 1 == lines.len() as u64 => support::refused(refusal.code()),
        Some(refusal) => panic!("refused early: {refusal}"),
    }
}

#[test]
fn answers_each_transition_row_as_it_says() {
    for file in ["transitions/refused.jsonl", "transitions/accepted.jsonl"] {
        let wrong = support::wrong_answers(file, answer);
        assert!(wrong.is_empty(), "{file}: {wrong:#?}");
    }
}

#[test]
fn refuses_each_refused_row_by_its_rule() {
    for row in support::vectors("transitions/refused.jsonl") {
        let lines = support::transition_events(&row.given);
        let (_, refusal) = judge(&row.name, &lines);
        let refusal = refusal.unwrap_or_else(|| panic!("{}: accepted", row.name));
        assert_eq!(
            Some(refusal.rule.id()),
            row.rule.as_deref(),
            "{}: {refusal}",
            row.name
        );
    }
}
