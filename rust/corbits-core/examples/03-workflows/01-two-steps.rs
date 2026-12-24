//! A workflow is an `async fn` that calls tools through its `Flow`. Each
//! await is a step: what it gave is kept in the run's log, so a run that is
//! taken over goes on after it. Here one tool counts the stock, and the next
//! is told what the first gave. No model is asked anything.
//! `cargo run --example two-steps`
//!
//! It prints:
//!
//! ```text
//! Ordered 8 of KETTLE-1.
//! 1 run.started restock
//! 2 director.resolved restock
//! 3 step.started stock_level
//! 4 intent.tools.run stock_level-1, tool stock_level
//! 5 outcome.tools.run stock_level-1
//! 6 step.completed stock_level
//! 7 step.started place_order
//! 8 intent.tools.run place_order-1, tool place_order
//! 9 outcome.tools.run place_order-1
//! 10 step.completed place_order
//! 11 run.completed
//! ```

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

const FULL_SHELF: u32 = 10;

/// Counts the units of an article in stock.
#[tool]
fn stock_level(sku: String) -> u32 {
    if sku == "KETTLE-1" {
        2
    } else {
        0
    }
}

/// Orders units of an article.
#[tool]
fn place_order(sku: String, units: u32) -> String {
    format!("Ordered {units} of {sku}.")
}

async fn restock(flow: Flow, sku: String) -> Result<String, Failure> {
    let in_stock = flow.call(stock_level { sku: sku.clone() }).await?;
    let units = FULL_SHELF.saturating_sub(in_stock);
    flow.call(place_order { sku, units }).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let restock =
        Workflow::new("restock", "1", restock).tools([stock_level::tool(), place_order::tool()]);

    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&restock, "KETTLE-1").await?;
    println!("{}", run.output::<String>().await?);

    for event in run.events().await? {
        println!("{event}");
    }
    Ok(())
}
