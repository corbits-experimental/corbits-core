//! A service that embeds Core: one runtime for its whole life and one run
//! per customer, reached from its request handlers. The handlers are plain
//! functions here; a web framework calls them the same way.
//! `cargo run --example host`
//!
//! It prints:
//!
//! ```text
//! "You have your 40 euros back."
//! "You are welcome."
//! ```

use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, Agent, GateAnswer, LocalRuntime, RuntimeError, Shaped, Tool, ToolUse};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize, Shaped)]
struct Refund {
    euros: u32,
}

async fn refund(ask: Refund, tool_use: ToolUse) -> Result<String, String> {
    let customer = &tool_use.context.run_id;
    Ok(format!("{} euros refunded to {customer}", ask.euros))
}

/// The state of the service, cheap to clone into each handler.
#[derive(Clone)]
struct Desk {
    runtime: LocalRuntime,
    agent: Agent,
}

impl Desk {
    fn new(model: Scripted) -> Result<Self, RuntimeError> {
        let agent = Agent::new("desk")
            .system_prompt("Help the customer.")
            .tool(Tool::new("refund", "Refunds the customer.", refund).needs_approval())
            .conversation();
        // `.stores(...)` keeps the runs in a database, and `.director` goes
        // on with those the process before this one left.
        let runtime = LocalRuntime::builder()
            .inference(model)
            .director(agent.clone())
            .build()?;
        Ok(Self { runtime, agent })
    }

    /// `POST /customers/{id}/messages`: returns once the message is stored.
    async fn message(&self, customer: &str, text: &str) -> Result<(), RuntimeError> {
        match self.runtime.open(customer).await {
            Ok(run) => run.send(text).await,
            Err(why) if why.code() == Some("no-such-run") => {
                self.runtime
                    .start(&self.agent, text)
                    .run_id(customer)
                    .await?;
                Ok(())
            }
            Err(why) => Err(why),
        }
    }

    /// `GET /customers/{id}`: the reply, and the gates that wait for a
    /// colleague.
    async fn status(&self, customer: &str) -> Result<Value, RuntimeError> {
        let report = self.runtime.open(customer).await?.settled().await?;
        Ok(json!({ "reply": report.reply, "gates": report.gates }))
    }

    /// `POST /customers/{id}/gates/{gate}`: a colleague clicked yes.
    async fn approve(&self, customer: &str, gate: &str) -> Result<(), RuntimeError> {
        let run = self.runtime.open(customer).await?;
        run.answer(gate, GateAnswer::approved()).await
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let desk = Desk::new(Scripted::new([
        call_tool("refund", json!({ "euros": 40 })),
        say("You have your 40 euros back."),
        say("You are welcome."),
    ]))?;

    desk.message("customer-7", "I want my money back.").await?;
    let status = desk.status("customer-7").await?;
    let gate = status["gates"][0]["gateId"].as_str().ok_or("no gate")?;
    desk.approve("customer-7", gate).await?;
    println!("{}", desk.status("customer-7").await?["reply"]);

    desk.message("customer-7", "Thanks!").await?;
    println!("{}", desk.status("customer-7").await?["reply"]);

    // On SIGTERM: every run stops where it is and lets go of its lease.
    desk.runtime.shutdown().await;
    Ok(())
}
