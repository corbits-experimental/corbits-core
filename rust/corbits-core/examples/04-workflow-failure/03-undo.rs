//! `undo` says beside a step what takes it back. When a later step fails, the
//! workflow undoes what it did, last step first, and then fails with that
//! step's own error: a declined card lets the goods go, and the order does not
//! complete. As a document this is
//! `07-workflow-documents/04-document-compensate`. `cargo run --example undo`
//!
//! It prints:
//!
//! ```text
//! reserved a lamp
//! charged as ch_1
//! reserved a yacht
//! released the yacht
//! the run failed: card-declined: over the limit
//! ```

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Order {
    item: String,
    cents: u32,
}

/// Sets the goods aside.
#[tool]
fn reserve(item: String) {
    println!("reserved a {item}");
}

/// Puts the goods back. It may be called twice, or for goods that were never
/// set aside, when a process died: that must do no harm.
#[tool]
fn release(item: String) {
    println!("released the {item}");
}

/// Charges the card, and answers the charge's id.
#[tool]
fn charge(cents: u32) -> Result<String, Failure> {
    if cents > 10_000 {
        return Err(Failure::new("card-declined", "over the limit"));
    }
    Ok("ch_1".into())
}

async fn order(flow: Flow, Order { item, cents }: Order) -> Result<String, Failure> {
    flow.call(reserve { item: item.clone() })
        .undo(|_| release { item })
        .await?;
    flow.call(charge { cents }).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let tools = [reserve::tool(), release::tool(), charge::tool()];
    let orders = Workflow::new("shop/order", "1", order).tools(tools);
    let runtime = LocalRuntime::builder().build()?;

    let lamp = Order {
        item: "lamp".into(),
        cents: 4_000,
    };
    let run = runtime.start(&orders, lamp).await?;
    println!("charged as {}", run.output::<String>().await?);

    let yacht = Order {
        item: "yacht".into(),
        cents: 4_000_000,
    };
    let run = runtime.start(&orders, yacht).await?;
    println!("{}", run.output::<String>().await.unwrap_err());
    Ok(())
}
