//! `08-what-it-must-produce` as data. A skipped step is no failure, so a run
//! whose steps were all skipped completes, with nothing. `output` says what the
//! workflow must produce: a run that ends without it fails, and says which step
//! was skipped. `cargo run --example what-it-must-produce-document`

use corbits_core::document::{call, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::{tool, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    id: String,
    in_stock: bool,
}

/// Ships an order.
#[tool]
fn ship(order: String) -> String {
    format!("P-{order}")
}

fn order(must_ship: bool) -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("order");
    let order: Later<Order> = doc.input();
    let ship = call!(ship { order: order.id }).when(&order.in_stock);
    let parcel = doc.add("ship", ship);
    if must_ship {
        doc.output(parcel);
    }
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let registry = Registry::new().tool(ship::tool());
    let runtime = LocalRuntime::builder().build()?;
    let missing = || Order {
        id: "A-1".into(),
        in_stock: false,
    };

    let lenient = registry.load(&order(false)?)?;
    let run = runtime.start(&lenient, missing()).await?;
    println!("{}", run.output::<Value>().await?); // {}

    let strict = registry.load(&order(true)?)?;
    let run = runtime.start(&strict, missing()).await?;
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: invalid-output: workflow order: its output did not resolve: no output in steps.ship.output: ship was skipped because its when read false
    Ok(())
}
