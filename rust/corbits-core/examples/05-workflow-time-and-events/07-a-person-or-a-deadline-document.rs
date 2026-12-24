//! The race of `07-a-person-or-a-deadline` as a document. A race gives the
//! name of its `winner`, and each step after it runs `when` that is its own.
//! The nudge is a `send`, a message by the runtime's messaging port, which the
//! async function has not. `cargo run --example a-person-or-a-deadline-document`
//!
//! It prints:
//!
//! ```text
//! published: Boil water with sunshine.
//! approved: publish completed, nudge skipped
//! to "editor@example.com": Still waiting
//! expired: publish skipped, nudge completed
//! ```

use std::time::Duration;

use corbits_core::document::{call, race, send, wait, DocumentBuilder, Later, Registry};
use corbits_core::ports::driven::{Messaging, PortContext, SendInput, SendOutput};
use corbits_core::testing::tokio_clock;
use corbits_core::{async_trait, json, tool, Failure, GateAnswer, LocalRuntime, Run, ToolAnswer};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Asks the editor, who answers when they have the time.
#[tool]
fn ask_editor(line: String) -> ToolAnswer {
    ToolAnswer::ask(line)
}

/// Publishes a line.
#[tool]
fn publish(line: String) {
    println!("published: {line}");
}

/// Prints what a real one would send.
struct Printed;

#[async_trait]
impl Messaging for Printed {
    async fn send(&self, input: SendInput, context: PortContext) -> Result<SendOutput, Failure> {
        let message = input.message;
        let subject = message.subject.unwrap_or_default();
        println!("to {}: {subject}", json!(message.to));
        Ok(SendOutput::delivered(context.intent_id))
    }
}

async fn tell(run: &Run) -> Result<(), Box<dyn std::error::Error>> {
    let outcome: String = run.output().await?;
    let steps = run.state().await?.steps;
    let phase = |step: &str| steps[step].phase.as_str();
    let (publish, nudge) = (phase("publish"), phase("nudge"));
    println!("{outcome}: publish {publish}, nudge {nudge}");
    Ok(())
}

#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("launch");
    let line: Later<String> = doc.input();
    let answer = race()
        .racer("approved", call!(ask_editor { line: line }))
        .racer("expired", wait(DAY));
    let first = doc.add("answer", answer);
    let publish = call!(publish { line: line });
    doc.add("publish", publish.when(first.winner.equals("approved")));
    let nudge = send("editor@example.com")
        .subject("Still waiting")
        .input(&line);
    doc.add("nudge", nudge.when(first.winner.equals("expired")));
    doc.output(&first.winner);

    let launch = Registry::new()
        .tools([ask_editor::tool(), publish::tool()])
        .load(&doc.build()?)?;
    let runtime = LocalRuntime::builder()
        .clock(tokio_clock("2026-03-02T09:00:00Z"))
        .messaging(Printed)
        .build()?;

    let run = runtime.start(&launch, "Boil water with sunshine.").await?;
    let gate = run.gate("answer-approved").await?;
    run.answer(&gate, GateAnswer::content("Ship it.")).await?;
    tell(&run).await?;

    let run = runtime.start(&launch, "Boil water with sunshine.").await?;
    tell(&run).await
}
