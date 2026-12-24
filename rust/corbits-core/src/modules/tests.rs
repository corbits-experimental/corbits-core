use std::sync::Mutex;

use serde_json::json;

use super::*;
use crate::state::tests::event_of;

/// Keeps what each event of it carried, and where its state was held.
pub(crate) struct Notes {
    spec: ModuleSpec,
    held_at: Mutex<Vec<usize>>,
}

pub(crate) fn notes() -> Notes {
    let text = || Shape::object().required("text", Shape::string());
    let spec = ModuleSpec::builder("notes")
        .event("kept", text())
        .op("save", ModuleOp::new(text(), text()))
        .input("note", text())
        .build();
    Notes {
        spec: spec.unwrap(),
        held_at: Mutex::default(),
    }
}

impl Module for Notes {
    fn spec(&self) -> &ModuleSpec {
        &self.spec
    }

    fn init(&self) -> Result<Value, ModuleError> {
        Ok(Vec::<Value>::with_capacity(16).into())
    }

    fn reduce(
        &self,
        mut state: Value,
        event: ModuleEvent<'_>,
        kernel: &RunState,
    ) -> Result<Value, ModuleError> {
        assert!(!kernel.modules.contains_key("notes"));
        let list = state.as_array_mut().ok_or("the state is a list")?;
        list.push(match event {
            ModuleEvent::Decision { data, .. } if data["text"] == "bug" => panic!("a bug"),
            ModuleEvent::Decision { data, .. } => data.clone(),
            ModuleEvent::Intent {
                intent_id, input, ..
            } => json!([intent_id, input]),
            ModuleEvent::Outcome {
                intent_id, result, ..
            } => json!([intent_id, result]),
            ModuleEvent::Input {
                input_id,
                principal,
                data,
                ..
            } => json!([input_id, principal, data]),
        });
        self.held_at.lock().unwrap().push(list.as_ptr().addr());
        Ok(state)
    }
}

/// A log of a run whose director carries `notes`, then `events`.
fn log(events: &[(&str, Value)]) -> Vec<Value> {
    let started = json!({ "directorRef": "a", "trigger": { "type": "manual", "payload": {} } });
    let modules = json!([{ "name": "notes", "version": 1 }]);
    let resolved = json!({ "directorRef": "a", "directorHash": "1", "modules": modules });
    let first = [("run.started", started), ("director.resolved", resolved)];
    let events = first.into_iter().chain(events.iter().cloned());
    let numbered = events.zip(1..);
    let event =
        |((kind, data), seq): ((&str, Value), u64)| to_json(&event_of("r", seq, kind, &data));
    numbered.map(event).collect()
}

fn kept(text: &str) -> (&'static str, Value) {
    ("notes:kept", json!({ "data": { "text": text } }))
}

#[test]
fn a_reducer_is_given_what_the_wrapper_holds() {
    let saved = json!({ "text": "b" });
    let result = json!({ "ok": true, "output": saved });
    let note = json!({ "inputId": "notes:1", "principal": "ann", "data": saved });
    let log = log(&[
        kept("a"),
        (
            "intent.notes:save",
            json!({ "intentId": "i", "input": saved }),
        ),
        (
            "outcome.notes:save",
            json!({ "intentId": "i", "result": result }),
        ),
        ("input.notes:note", note),
    ]);
    let module = notes();
    let read = read_run(&log, &[&module]).unwrap();
    assert_eq!(
        *read.state.module(&module).unwrap(),
        json!([
            { "text": "a" },
            ["i", saved],
            ["i", result],
            ["notes:1", "ann", saved],
        ])
    );
}

#[test]
fn a_state_is_handed_on_and_not_copied_at_each_event() {
    let module = notes();
    read_run(&log(&[kept("a"), kept("b"), kept("c")]), &[&module]).unwrap();
    let held_at = module.held_at.lock().unwrap();
    assert_eq!(held_at.len(), 3);
    assert!(held_at.iter().all(|at| *at == held_at[0]));
}

#[test]
fn a_reducer_that_panics_is_a_module_that_failed() {
    let error = read_run(&log(&[kept("bug")]), &[&notes()]).unwrap_err();
    assert!(matches!(error, ReadRunError::Module(_)));
    assert_eq!(error.to_string(), "module notes: panicked: a bug");
}

#[test]
fn a_format_is_a_number_however_it_is_written() {
    let mut events = log(&[]);
    events[0]["v"] = json!(1.0);
    assert_eq!(read_run(&events, &[]).unwrap().state.head, 2);
    events[0]["v"] = json!(2);
    let error = read_run(&events, &[]).unwrap_err();
    assert!(
        matches!(error, ReadRunError::Refused(failure) if failure.code() == Some("unsupported-format"))
    );
}

#[test]
fn a_malformed_event_is_no_fault_of_a_module() {
    let mut events = log(&[]);
    events[1]["data"]["modules"] = json!("notes");
    let error = read_run(&events, &[]).unwrap_err();
    assert!(matches!(
        error,
        ReadRunError::Malformed { seq: Some(2), .. }
    ));
    let mut events = log(&[]);
    events[0]["data"] = json!({});
    let error = read_run(&events, &[]).unwrap_err();
    assert!(matches!(
        error,
        ReadRunError::Malformed { seq: Some(1), .. }
    ));
    // A kind no one knows is told before a fault later or earlier in the log.
    events[1]["kind"] = json!("run.paused");
    let error = read_run(&events, &[]).unwrap_err();
    assert!(
        matches!(error, ReadRunError::Refused(failure) if failure.code() == Some("unknown-kind"))
    );
}
