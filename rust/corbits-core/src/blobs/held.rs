//! Which values of a log its state still holds, so an erasure of a live run
//! takes none it needs (§3.7). Each value asked about is swapped for a mark
//! of its own and the log folded: the marks in the state are the values it
//! holds.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::event::decision::ValuePosition;
use crate::event::kind::{classify, KindOf};
use crate::event::{parse_event, Event};
use crate::json::{replace_at, to_json, value_at};
use crate::state::{reduce, RunState};

/// No value of a log starts with a NUL and these words by chance.
fn mark(value: &ValuePosition) -> String {
    format!("\u{0}held:{}:{}", value.seq, value.path)
}

/// `token` in the shape of the value it stands in for, so the marked event
/// is one the typed reading takes.
fn stand_in(value: Option<&Value>, path: &str, token: &str) -> Value {
    let text = json!({ "type": "text", "text": token });
    let turn = json!({
        "role": "user", "content": [text], "at": "1970-01-01T00:00:00.000Z"
    });
    match value {
        Some(Value::String(_)) => json!(token),
        Some(Value::Array(_)) if path.ends_with("/turns") || path.ends_with("/summary") => {
            json!([turn])
        }
        Some(Value::Array(_)) if path.ends_with("/attachments") => json!([{
            "name": token,
            "blob": format!("sha256-{}", "0".repeat(64)),
            "mediaType": "text/plain",
            "size": 0,
        }]),
        Some(Value::Array(_)) => json!([text]),
        _ => json!({ token: true }),
    }
}

fn find<'a>(value: &'a Value, found: &mut HashSet<&'a str>) {
    match value {
        Value::String(text) => {
            found.insert(text);
        }
        Value::Array(items) => items.iter().for_each(|item| find(item, found)),
        Value::Object(map) => {
            for (key, item) in map {
                found.insert(key);
                find(item, found);
            }
        }
        _ => {}
    }
}

/// The event with a mark in the place of each of `values`.
fn marked(event: &Event, values: &[&ValuePosition]) -> Event {
    let mut marked = event.clone();
    for value in values {
        let mut json = to_json(&marked);
        let stand = stand_in(
            value_at(&json["data"], &value.path),
            &value.path,
            &mark(value),
        );
        // A position the event has no value at is held by nothing.
        if !replace_at(&mut json["data"], &value.path, stand) {
            continue;
        }
        if let Ok(event) = parse_event(json) {
            marked = event;
        }
    }
    marked
}

/// Which of `values` the state after `events` holds, in the order given. A
/// module's state is its reducer's own, so its values count as held.
pub fn held_values(events: &[Event], values: &[ValuePosition]) -> Vec<ValuePosition> {
    held_from(events, values, RunState::default())
}

/// As `held_values`, for events that follow `state`.
pub fn held_from(
    events: &[Event],
    values: &[ValuePosition],
    mut state: RunState,
) -> Vec<ValuePosition> {
    let mut asked: HashMap<u64, Vec<&ValuePosition>> = HashMap::new();
    for value in values {
        asked.entry(value.seq.get()).or_default().push(value);
    }
    let mut modules = HashSet::new();
    for event in events {
        let Some(values) = asked.get(&event.seq) else {
            reduce(&mut state, event);
            continue;
        };
        if matches!(classify(&event.payload.kind()), KindOf::Module { .. }) {
            modules.extend(values.iter().map(|value| mark(value)));
            reduce(&mut state, event);
        } else {
            reduce(&mut state, &marked(event, values));
        }
    }
    let state = to_json(&state);
    let mut found = HashSet::new();
    find(&state, &mut found);
    let held = |value: &&ValuePosition| {
        let mark = mark(value);
        modules.contains(&mark) || found.contains(mark.as_str())
    };
    values.iter().filter(held).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_position_no_event_has_is_held_by_nothing() {
        let event = serde_json::json!({
            "v": 1, "runId": "r", "seq": 1, "id": "e", "at": "2026-11-24T10:00:00.000Z",
            "actor": { "executorId": "x", "lease": 1 }, "causationId": "c",
            "kind": "checkpoint", "data": { "message": "m" },
        });
        let deep = ValuePosition {
            seq: std::num::NonZeroU64::MIN,
            path: "/a".repeat(200_000),
        };
        let events = [parse_event(event).unwrap()];
        assert_eq!(held_values(&events, &[deep]), []);
    }
}
