//! Keeping a long conversation short. A `turn.compacted` event puts other turns
//! in the place of those it names, and the model is shown them from then on. An
//! `Agent` writes none, so a director around it does, as in `02-a-handoff`: when
//! a message comes and the conversation is long, all of it gives way to a summary
//! first. Here a function makes that, of what the user said. The log keeps every
//! turn. `cargo run --example compaction`

use corbits_core::event::decision::TurnCompacted;
use corbits_core::event::shapes::{Role, Turn};
use corbits_core::event::Decision;
use corbits_core::testing::Scripted;
use corbits_core::{
    Agent, Cause, Command, Director, DirectorError, Draft, LocalRuntime, On, RunState, Tool,
};

/// The most turns a conversation has when a message comes.
const LONG: usize = 4;

#[derive(Clone)]
struct Compacting {
    agent: Agent,
    hash: String,
}

impl Compacting {
    fn new(agent: Agent) -> Self {
        let hash = format!("compacting-1/{}", agent.hash());
        Self { agent, hash }
    }
}

/// What the user said, word for word.
fn summary<'a>(turns: impl Iterator<Item = &'a Turn>) -> String {
    let said = turns.filter(|turn| turn.role == Role::User);
    let said: Vec<_> = said.map(Turn::text).collect();
    format!("The user said: {}", said.join(" "))
}

impl Director for Compacting {
    fn director_ref(&self) -> &str {
        self.agent.director_ref()
    }
    fn hash(&self) -> &str {
        &self.hash
    }
    fn tools(&self) -> &[Tool] {
        self.agent.tools()
    }
    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        let turns = &state.conversation;
        let (Some(first), Some(last)) = (turns.first(), turns.last()) else {
            return self.agent.decide(state, cause);
        };
        // Only between a reply and the next message: a tool's call that has no
        // result yet must stay in sight.
        let rests = last.turn.role == Role::Assistant && last.turn.tool_calls().is_empty();
        if !matches!(run.on(), On::Message(_)) || !rests || turns.len() < LONG {
            return self.agent.decide(state, cause);
        }
        let text = summary(turns.iter().map(|entry| &entry.turn));
        run.append(Decision::TurnCompacted(TurnCompacted {
            from_seq: first.seq.try_into()?,
            to_seq: last.seq.try_into()?,
            summary: vec![Turn::user(text, run.now().clone())],
            compactor: "user-said".into(),
            reason: "long".into(),
        }));
        let mut commands = run.finish()?;
        commands.extend(self.agent.decide(state, cause)?);
        Ok(commands)
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new(["Pasta or rice?", "Tomato or pesto?", "Pesto it is."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let cook = Agent::new("cook")
        .system_prompt("Help the user decide what to cook.")
        .conversation();

    let run = runtime.start(&Compacting::new(cook), "Hello!").await?;
    run.settled().await?;
    for said in ["Pasta.", "Pesto."] {
        run.send(said).await?;
        run.settled().await?;
    }
    for entry in run.state().await?.conversation.iter() {
        println!("{}", entry.turn.text());
    }
    // The user said: Hello! Pasta.
    // Pesto.
    // Pesto it is.
    Ok(())
}
