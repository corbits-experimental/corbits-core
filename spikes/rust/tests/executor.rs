mod support;

use interchange::event::Event;
use interchange::state::{fold, RunStatus};
use interchange::transition::validate_transition;

/// Every event is a legal transition from the state before it.
fn assert_valid(log: &[Event]) {
    let mut state = interchange::state::RunState::default();
    for event in log {
        validate_transition(&state, event)
            .unwrap_or_else(|refusal| panic!("seq {}: {}", event.seq, refusal.message));
        interchange::state::reduce(&mut state, event);
    }
}

fn kinds(log: &[Event]) -> Vec<String> {
    log.iter().map(|e| e.payload.kind()).collect()
}

#[tokio::test]
async fn the_agent_calls_the_model_and_the_tool_and_replies() {
    let log = support::demo::completes().await;
    assert_valid(&log);
    assert_eq!(
        kinds(&log),
        [
            "run.started",
            "director.resolved",
            "turn.appended",
            "intent.inference.complete",
            "outcome.inference.complete",
            "turn.appended",
            "intent.tools.run",
            "outcome.tools.run",
            "turn.appended",
            "intent.inference.complete",
            "outcome.inference.complete",
            "turn.appended",
            "run.completed",
        ]
    );
    let state = fold(&log, None);
    assert_eq!(state.status.status, RunStatus::Completed);
    assert_eq!(
        state.status.output.unwrap().reference,
        "text:The tool said: hello"
    );
    assert_eq!(state.conversation.len(), 4);
}
