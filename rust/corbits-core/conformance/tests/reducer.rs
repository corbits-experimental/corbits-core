mod support;

use corbits_core::event::parse_event;
use corbits_core::state::{reduce, RunState};

#[test]
fn every_golden_log_folds_to_its_recorded_state_after_every_event() {
    for name in support::golden_names() {
        let events = support::golden_log(&name);
        let states = support::golden_states(&name);
        assert_eq!(states.len(), events.len(), "{name}: one state per event");
        let mut state = RunState::default();
        for (line, recorded) in events.into_iter().zip(states) {
            let event = parse_event(line).unwrap();
            assert_eq!(event.seq, recorded.seq, "{name}");
            reduce(&mut state, &event);
            let folded = serde_json::to_value(&state).unwrap();
            assert_eq!(folded, recorded.state, "{name} after seq {}", event.seq);
        }
    }
}

#[test]
fn a_run_and_its_child_keep_the_pools_their_events_name() {
    let mut state = RunState::default();
    for line in support::pooled_parent_child() {
        reduce(&mut state, &parse_event(line).unwrap());
    }
    let folded = serde_json::to_value(&state).unwrap();
    assert_eq!(folded["status"]["pool"], "lab");
    let children = folded["children"].as_object().unwrap();
    assert!(!children.is_empty());
    assert!(children.values().all(|child| child["pool"] == "device"));
}
