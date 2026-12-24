//! A support workflow that is stored as JSON: what is wrong with one, what
//! it needs, and a run of it. `cargo run --example document-support`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use corbits_core::document::Registry;
use corbits_core::testing::Scripted;
use corbits_core::{json, tool, Agent, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const STORED: &str = r#"{
  "id": "support",
  "steps": {
    "ticket": { "compute": "ticket" },
    "triage": { "run": "triage", "after": ["ticket"] },
    "refund": {
      "tool": "refund",
      "input": { "from": "input" },
      "when": { "equals": [{ "from": "steps.triage.output" }, { "literal": "refund" }] }
    },
    "answer": {
      "run": "answerer",
      "input": { "from": "steps.ticket.output" },
      "when": { "equals": [{ "from": "steps.triage.output" }, { "literal": "answer" }] }
    }
  },
  "tools": ["refund"],
  "output": { "firstOf": [{ "from": "steps.refund.output" }, { "from": "steps.answer.output" }] }
}"#;

#[derive(Serialize, Deserialize, Shaped)]
struct Ticket {
    order: String,
    text: String,
}

fn ticket(ticket: Ticket) -> Result<String, String> {
    let text = ticket.text.trim();
    if text.is_empty() {
        return Err(format!(
            "the ticket for order {} says nothing",
            ticket.order
        ));
    }
    Ok(format!("Order {}: {text}", ticket.order))
}

/// Refunds an order.
#[tool]
fn refund(order: String, text: String) -> String {
    format!("Refunded order {order}, since {text}")
}

fn registry() -> Registry {
    let triage = "Reply refund or answer: what does the ticket need?";
    let answer = "Answer the customer's ticket in one line.";
    Registry::new()
        .director(Agent::new("triage").system_prompt(triage))
        .director(Agent::new("answerer").system_prompt(answer))
        .tool(refund::tool())
        .function("ticket", "1", ticket)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let support: WorkflowDocument = STORED.parse()?;
    let registry = registry();
    let loaded = registry.load(&support)?;

    let model = Scripted::new(["answer", "Yes, more slowly."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let question = json!({ "order": "A-2", "text": "Does it work on a cloudy day?" });
    let run = runtime.start(&loaded, question).await?;
    println!("{}", run.output::<String>().await?); // Yes, more slowly.

    // One that names what is not here is refused before anything runs.
    let renamed = STORED.replace(r#""run": "triage""#, r#""run": "sorter""#);
    println!("{}", registry.load(&renamed.parse()?).unwrap_err());
    // workflow support: step triage: names the agent or workflow sorter, which is not known here; known: answerer, triage (line 5, column 24)

    // One that is no workflow is no `WorkflowDocument`.
    let headless = STORED.replace(r#""run": "triage", "#, "");
    println!("{}", headless.parse::<WorkflowDocument>().unwrap_err());
    // workflow support: step triage: has none of run, tool, call, send, receive, compute, map, loop, wait, race; a step has one, naming what it calls (line 5, column 5)
    Ok(())
}
