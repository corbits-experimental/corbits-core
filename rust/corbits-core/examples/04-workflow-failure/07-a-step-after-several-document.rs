//! `07-a-step-after-several` as data. A step waits until all that it reads,
//! and all in its `after`, is settled. It runs if what it reads has a value
//! and none of those was lost to a failure, and is skipped otherwise, as is
//! then each that reads of it. So the shipping comes after the charge, though
//! it reads nothing of it, and an unpaid order never ships.
//! `cargo run --example a-step-after-several-document`

use corbits_core::document::{call, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::{tool, Failure, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    item: String,
    cents: u32,
}

/// Packs the goods, and answers the parcel.
#[tool]
fn pack(item: String) -> String {
    format!("a {item}")
}

/// Charges the card.
#[tool]
fn charge(cents: u32) -> Result<(), Failure> {
    if cents > 10_000 {
        return Err(Failure::new("card-declined", "over the limit"));
    }
    Ok(())
}

/// Ships a parcel.
#[tool]
fn ship(parcel: String) -> String {
    format!("shipped {parcel}")
}

/// Tells the customer that there will be no parcel.
#[tool]
fn apologize(why: String) -> String {
    format!("sorry: {why}")
}

fn order() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("order");
    let order: Later<Order> = doc.input();

    let parcel = doc.add("pack", call!(pack { item: order.item }));
    let charge = call!(charge { cents: order.cents })
        .after(&parcel)
        .on_failure("apologize");
    let charge = doc.add("charge", charge);
    let sorry = call!(apologize {
        why: charge.error().message
    });
    let sorry = doc.add("apologize", sorry);
    let shipped = doc.add("ship", call!(ship { parcel }).after(&charge));

    doc.output(shipped.or(&sorry));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let tools = [
        pack::tool(),
        charge::tool(),
        ship::tool(),
        apologize::tool(),
    ];
    let orders = Registry::new().tools(tools).load(&order()?)?;
    let runtime = LocalRuntime::builder().build()?;
    let lamp = |cents| Order {
        item: "lamp".into(),
        cents,
    };

    let run = runtime.start(&orders, lamp(4_000)).await?;
    println!("{}", run.output::<String>().await?); // shipped a lamp

    let run = runtime.start(&orders, lamp(40_000)).await?;
    println!("{}", run.output::<String>().await?);
    // sorry: step charge: tool charge answered with an error: over the limit
    let state = run.state().await?;
    println!("{:?}", state.steps["ship"].by); // Some("charge")
    Ok(())
}
