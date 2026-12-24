//! Erasing one message from a conversation that goes on. With every value in a
//! blob, `Removal::named` deletes those named, and the log is kept. But a run
//! that has not ended still holds its turns, so a turn's value stays until a
//! `turn.compacted` event stands in for the turn. Here a director around the
//! agent, as in `15-opening-up-the-agent/02-a-handoff`, appends one when it is
//! sent a `redact` signal. Then the message can go, and the run answers on.
//! `cargo run --example erase-one-message`

use corbits_core::event::decision::TurnCompacted;
use corbits_core::event::shapes::Turn;
use corbits_core::event::{Decision, Event};
use corbits_core::testing::Scripted;
use corbits_core::{
    json, Agent, Cause, Command, Director, DirectorError, Draft, LocalRuntime, On, Removal, Run,
    RunState, SignalName, Stores,
};

/// Has the turns of these events replaced by one that says they are erased.
const REDACT: SignalName<Vec<u64>> = SignalName::new("redact");

#[derive(Clone)]
struct Redacting {
    agent: Agent,
    hash: String,
}

impl Redacting {
    fn new(agent: Agent) -> Self {
        let hash = format!("redacting-1/{}", agent.hash());
        Self { agent, hash }
    }
}

impl Director for Redacting {
    fn director_ref(&self) -> &str {
        self.agent.director_ref()
    }
    fn hash(&self) -> &str {
        &self.hash
    }
    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        let seqs = match run.on() {
            On::Signal(name, signal) if name == REDACT.as_str() => signal.read(REDACT)?,
            _ => return self.agent.decide(state, cause),
        };
        for entry in state.conversation.iter() {
            if seqs.contains(&entry.seq) {
                let mut turn = Turn::user("[erased]", entry.turn.at.clone());
                turn.role = entry.turn.role;
                run.append(Decision::TurnCompacted(TurnCompacted {
                    from_seq: entry.seq.try_into()?,
                    to_seq: entry.seq.try_into()?,
                    summary: vec![turn],
                    compactor: "redact".into(),
                    reason: "erasure request".into(),
                }));
            }
        }
        run.finish()
    }
}

/// The events of a run that hold the PIN.
async fn with_pin(run: &Run) -> Result<Vec<Event>, Box<dyn std::error::Error>> {
    let mut events = run.events().await?;
    events.retain(|event| json!(event).to_string().contains("PIN is 4921"));
    Ok(events)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder()
        .stores(Stores::in_memory().spill_over(0))
        .inference(Scripted::new(["Hello.", "Noted.", "Yes, still here."]))
        .build()?;
    let clerk = Agent::new("clerk").system_prompt("Note.").conversation();
    let run = runtime.start(&Redacting::new(clerk), "Hi.").await?;
    run.settled().await?;
    run.send("My PIN is 4921.").await?;
    run.settled().await?;

    let told = with_pin(&run).await?;
    let values: Vec<_> = told.iter().flat_map(Event::spilled).collect();
    println!("{}", json!(values));
    // [{"seq":8,"path":"/message/content"},{"seq":9,"path":"/turn/content"}]

    let pin = Removal::named(values);
    if let Err(why) = run.remove(&pin).await {
        println!("{}", why.code().unwrap_or_default()); // value-in-use
    }

    let turns = with_pin(&run).await?;
    let turns: Vec<u64> = turns.iter().map(|event| event.seq).collect();
    run.signal(REDACT, turns).await?;
    run.settled().await?;
    run.remove(&pin).await?;
    println!("{}", with_pin(&run).await?.len()); // 0

    run.send("Are you still there?").await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Yes, still here.
    let state = run.state().await?;
    let turns = state.conversation.iter();
    let turns: Vec<_> = turns.map(|entry| entry.turn.text()).collect();
    println!("{}", turns.join("\n"));
    // Hi.
    // Hello.
    // [erased]
    // Noted.
    // Are you still there?
    // Yes, still here.
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    #[test]
    fn only_the_turns_named_are_replaced() {
        let clerk = Agent::new("clerk").conversation();
        let mut run = TestRun::start(Redacting::new(clerk), "My PIN is 4921.");
        run.model_replies("Noted.");
        run.signal(REDACT, [run.state().conversation[0].seq]);
        let turns = &run.state().conversation;
        let turns: Vec<_> = turns.iter().map(|entry| entry.turn.text()).collect();
        assert_eq!(turns, ["[erased]", "Noted."]);
    }
}
