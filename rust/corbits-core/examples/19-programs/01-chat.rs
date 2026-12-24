//! A chat in the terminal with an agent that looks orders up, and refunds
//! one once a person approved it. The model is scripted, so it runs offline:
//! give `inference` an adapter of a provider to talk to a real one.
//! `cargo run --example chat`
//!
//! It prints:
//!
//! ```text
//! agent: Your kettle was delivered. What is wrong with it?
//!   may it run refund {"order":7,"euros":40}?
//! agent: Done: 40 euros are on their way, receipt R-7.
//! ```

use std::sync::Arc;

use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, GateAnswer, LocalRuntime};
use serde::Serialize;

#[derive(Clone, Serialize)]
struct Order {
    number: u32,
    item: &'static str,
    euros: u32,
    delivered: bool,
}

/// Looks an order up.
#[tool]
async fn find_order(
    // No model sends it: `support` gives it.
    #[with] shop: Arc<[Order]>,
    /// The order's number.
    order: u32,
) -> Result<Order, String> {
    let found = shop.iter().find(|one| one.number == order);
    found.cloned().ok_or(format!("there is no order {order}"))
}

/// Refunds an order.
#[tool(needs_approval)]
async fn refund(order: u32, euros: u32) -> Result<String, String> {
    Ok(format!("{euros} euros refunded, receipt R-{order}"))
}

fn support(shop: Arc<[Order]>) -> Agent {
    Agent::new("support")
        .system_prompt("You help customers of a kettle shop. Be brief.")
        .tool(find_order::tool(shop))
        .tool(refund::tool())
        .conversation()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new([
        call_tool("find_order", json!({ "order": 7 })),
        say("Your kettle was delivered. What is wrong with it?"),
        call_tool("refund", json!({ "order": 7, "euros": 40 })),
        say("Done: 40 euros are on their way, receipt R-7."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let shop = Arc::new([Order {
        number: 7,
        item: "kettle",
        euros: 40,
        delivered: true,
    }]);
    let chat = runtime
        .start(&support(shop), "Hi, it is about order 7.")
        .await?;
    println!("agent: {}", chat.settled().await?.reply.unwrap_or_default());

    chat.send("It leaks. I want my money back.").await?;
    let mut report = chat.settled().await?;
    while let Some(gate) = report.gates.first() {
        let call = gate.call.as_ref().ok_or("it asks about no call")?;
        println!("  may it run {} {}?", call.name, json!(call.arguments));
        chat.answer(gate, GateAnswer::approved()).await?;
        report = chat.settled().await?;
    }
    println!("agent: {}", report.reply.unwrap_or_default());

    chat.cancel("the customer left").await?;
    chat.ended().await?;
    Ok(())
}
