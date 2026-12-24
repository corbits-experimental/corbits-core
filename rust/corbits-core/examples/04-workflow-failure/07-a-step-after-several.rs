//! What a step needs of those before it is an argument it takes, so it cannot
//! come before them, nor without them. `ship` takes the parcel and the charge
//! here, and an order whose card was declined has no charge to hand it: so an
//! order never ships unpaid.
//! `cargo run --example a-step-after-several`
//!
//! It prints:
//!
//! ```text
//! paid: Shipped("a lamp, paid by ch_1")
//! told the customer: over the limit
//! declined: Apologized
//! ```

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Order {
    item: String,
    cents: u32,
}

#[derive(Debug, Serialize, Deserialize)]
enum Outcome {
    Shipped(String),
    Apologized,
}

/// Packs the goods, and answers the parcel.
#[tool]
fn pack(item: String) -> String {
    format!("a {item}")
}

/// Charges the card, and answers the charge's id.
#[tool]
fn charge(cents: u32) -> Result<String, Failure> {
    if cents > 10_000 {
        return Err(Failure::new("card-declined", "over the limit"));
    }
    Ok("ch_1".into())
}

/// Ships a parcel that was paid for.
#[tool]
fn ship(parcel: String, charge: String) -> String {
    format!("{parcel}, paid by {charge}")
}

/// Tells the customer that there will be no parcel.
#[tool]
fn apologize(why: String) {
    println!("told the customer: {why}");
}

async fn order(flow: Flow, Order { item, cents }: Order) -> Result<Outcome, Failure> {
    let parcel = flow.call(pack { item }).await?;
    match flow.call(charge { cents }).await {
        Ok(charge) => {
            let shipped = flow.call(ship { parcel, charge }).await?;
            Ok(Outcome::Shipped(shipped))
        }
        Err(why) => {
            flow.call(apologize { why: why.message }).await?;
            Ok(Outcome::Apologized)
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let tools = [
        pack::tool(),
        charge::tool(),
        ship::tool(),
        apologize::tool(),
    ];
    let orders = Workflow::new("shop/order", "1", order).tools(tools);
    let runtime = LocalRuntime::builder().build()?;
    for (what, cents) in [("paid", 4_000), ("declined", 40_000)] {
        let item = "lamp".into();
        let run = runtime.start(&orders, Order { item, cents }).await?;
        println!("{what}: {:?}", run.output::<Outcome>().await?);
    }
    Ok(())
}
