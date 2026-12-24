//! `06-tell-someone` as data. `send` is a step that sends a message through
//! the messaging port: the runtime is given an adapter of yours, one `async`
//! method, with a mail or chat service behind it. The step stands in for the
//! refund, and reads what that was given and why it failed.
//! `cargo run --example tell-someone-document`

use std::sync::{Arc, Mutex};

use corbits_core::document::{
    call, later, send, DocumentBuilder, InvalidDocument, Later, Registry,
};
use corbits_core::ports::driven::{Messaging, OutboundMessage, PortContext, SendInput, SendOutput};
use corbits_core::{async_trait, json, tool, Failure, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

/// Keeps what it is given to send, where a real one would mail it.
#[derive(Default)]
struct Outbox(Mutex<Vec<OutboundMessage>>);

#[async_trait]
impl Messaging for Outbox {
    async fn send(&self, input: SendInput, context: PortContext) -> Result<SendOutput, Failure> {
        self.0.lock().unwrap().push(input.message);
        // A mail service would answer an id of its own.
        Ok(SendOutput::queued(context.intent_id))
    }
}

#[derive(Serialize, Deserialize, Shaped)]
struct Request {
    order: String,
}

/// What the message says.
#[derive(Serialize, Shaped)]
struct NoRefund {
    order: String,
    why: String,
}

/// Pays an order back.
#[tool]
fn refund(order: String) -> Result<String, Failure> {
    let why = format!("the card of {order} expired");
    Err(Failure::new("card-expired", why))
}

fn pay_back() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("refund");
    let request: Later<Request> = doc.input();
    let refund = call!(refund {
        order: request.order,
    });
    let refund = refund.on_failure_with("tell-ops", |failed| {
        send("ops@example.com")
            .subject("Refund failed")
            .input(later!(NoRefund {
                order: request.order,
                why: failed.message,
            }))
    });
    doc.add("refund", refund);
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pay_back = Registry::new().tool(refund::tool()).load(&pay_back()?)?;
    let outbox = Arc::new(Outbox::default());
    let runtime = LocalRuntime::builder().messaging(outbox.clone()).build()?;

    let run = runtime
        .start(&pay_back, json!({ "order": "A-1042" }))
        .await?;
    println!("{:?}", run.ended().await?.status); // Completed
    println!("{:#}", json!(outbox.0.lock().unwrap()[0]));
    // {
    //   "to": "ops@example.com",
    //   "subject": "Refund failed",
    //   "payload": {
    //     "order": "A-1042",
    //     "why": "step refund: tool refund answered with an error: the card of A-1042 expired"
    //   }
    // }
    Ok(())
}
