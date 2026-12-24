//! A person may never answer. `gate_timeout` says how long the agent waits at
//! a gate: after it the call is refused, the model is told so, and the run
//! goes on. Unsaid, it waits for as long as it takes.
//! `cargo run --example a-gate-nobody-answers`

use std::time::Duration;

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, LocalRuntime};

/// Sends the newsletter to every reader.
#[tool(needs_approval)]
fn send_newsletter(subject: String) -> String {
    format!("sent {subject}")
}

/// `patience` is how long somebody has to approve an issue.
fn editor(patience: Duration) -> Agent {
    Agent::new("editor")
        .system_prompt("Send the newsletter once it is approved.")
        .tool(send_newsletter::tool())
        .gate_timeout(patience)
}

fn model() -> Scripted {
    Scripted::new([
        call_tool("send_newsletter", json!({ "subject": "March" })),
        say("Nobody approved it, so it is not sent."),
    ])
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().inference(model()).build()?;
    // A person has a day. A moment keeps the example quick.
    let agent = editor(Duration::from_millis(20));
    let run = runtime.start(&agent, "Send the March issue.").await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    println!("{}", tool_results(&state)[0].text);
    // The request to run send_newsletter was not answered in time.
    println!("{}", report.reply.unwrap_or_default()); // Nobody approved it, so it is not sent.
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::tokio_clock;
    use corbits_core::{GateAnswer, Stores, WaitingOn};

    use super::*;

    const HOUR: Duration = Duration::from_secs(60 * 60);

    fn runtime() -> LocalRuntime {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let stores = Stores::in_memory_at(&clock);
        let runtime = LocalRuntime::builder().stores(stores).inference(model());
        runtime.build().unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn it_waits_for_the_day_and_no_longer() {
        let start = runtime().start(&editor(24 * HOUR), "Send it.");
        let run = start.await.unwrap();
        run.settled().await.unwrap();
        tokio::time::sleep(23 * HOUR).await;
        let report = run.report().await.unwrap();
        assert_eq!(report.waiting_on, Some(WaitingOn::Answer));

        tokio::time::sleep(2 * HOUR).await;
        assert!(run.report().await.unwrap().gates.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_issue_approved_in_time_is_sent() {
        let start = runtime().start(&editor(24 * HOUR), "Send it.");
        let run = start.await.unwrap();
        let gate = run.gate("send_newsletter").await.unwrap();
        run.answer(&gate, GateAnswer::approved()).await.unwrap();
        run.ended().await.unwrap();
        let state = run.state().await.unwrap();
        assert_eq!(tool_results(&state)[0].text, "sent March");
    }
}
