//! `01-two-steps` as data. `add` puts a step in a document and gives what
//! stands for its result, and a field of that is handed to the next step. The
//! document computes nothing itself, so here the tool that orders subtracts.
//! `cargo run --example two-steps-document`

use corbits_core::document::{call, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::{json, tool, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const FULL_SHELF: u32 = 10;

#[derive(Serialize, Deserialize, Shaped)]
struct Article {
    sku: String,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Stock {
    units: u32,
}

/// Counts the units of an article in stock.
#[tool]
fn stock_level(sku: String) -> Stock {
    let units = if sku == "KETTLE-1" { 2 } else { 0 };
    Stock { units }
}

/// Orders what is missing of an article.
#[tool]
fn fill_up(sku: String, in_stock: u32) -> String {
    let units = FULL_SHELF.saturating_sub(in_stock);
    format!("Ordered {units} of {sku}.")
}

fn restock() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("restock");
    let article: Later<Article> = doc.input();

    let count = doc.add("count", call!(stock_level { sku: article.sku }));
    let order = call!(fill_up {
        sku: article.sku,
        in_stock: count.units,
    });
    let order = doc.add("order", order);

    doc.output(order);
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let restock = restock()?;
    println!("{}", restock.as_json()["steps"]["order"]);
    // {"tool":"fill_up","input":{"object":{"sku":{"from":"input.sku"},"in_stock":{"from":"steps.count.output.units"}}}}

    let restock = Registry::new()
        .tools([stock_level::tool(), fill_up::tool()])
        .load(&restock)?;
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime
        .start(&restock, json!({ "sku": "KETTLE-1" }))
        .await?;
    println!("{}", run.output::<String>().await?); // Ordered 8 of KETTLE-1.
    Ok(())
}
