//! The checkout of `10-whichever-comes-first` as a document: a `race` of two
//! `receive` steps, and a refund `when` the withdrawal won. The log names the
//! racer that lost and the one that beat it.
//! `cargo run --example whichever-comes-first-document`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use std::sync::Arc;

use corbits_core::document::{
    call_op, later, race, receive, DocumentBuilder, FunctionName, Later, Registry,
};
use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::{Failure, LocalRuntime, Shaped};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    order: String,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charged {
    charge: String,
}

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Refunded {
    refund: String,
}

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Outcome {
    winner: String,
    refund: Option<Refunded>,
}

const SHOP: StateName<()> = StateName::new("shop");
const CHARGE: OpName<Order, Charged> = OpName::new("shop", "charge");
const REFUND: OpName<Charged, Refunded> = OpName::new("shop", "refund");
const SHIPPED: InputName<Order> = InputName::new("shop", "shipped");
const WITHDRAWN: InputName<Order> = InputName::new("shop", "withdrawn");
const SAME_ORDER: FunctionName<(Order, Order), bool> = FunctionName::new("same-order");

fn shop() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(SHOP, 1)
        .op(CHARGE, |(), _| {})
        .op(REFUND, |(), _| {})
        .input(SHIPPED, |(), _| {})
        .input(WITHDRAWN, |(), _| {})
        .build()
}

fn same_order(told: Order, order: Order) -> bool {
    told.order == order.order
}

async fn charge(order: Order) -> Result<Charged, Failure> {
    let charge = format!("ch_{}", order.order);
    Ok(Charged { charge })
}

async fn refund(charged: Charged) -> Result<Refunded, Failure> {
    let refund = format!("re_{}", charged.charge);
    Ok(Refunded { refund })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("checkout");
    let order: Later<Order> = doc.input();
    let charged = doc.add("charge", call_op(CHARGE).input(&order));
    let outcome = race()
        .racer("shipped", receive(SHIPPED).accepts(SAME_ORDER))
        .racer("withdrawn", receive(WITHDRAWN).accepts(SAME_ORDER))
        .input(&order)
        .after(&charged);
    let outcome = doc.add("outcome", outcome);
    let refund_it = call_op(REFUND).input(&charged);
    let refunded = doc.add("refund", refund_it.when(outcome.winner.equals("withdrawn")));
    doc.output(later!(Outcome {
        winner: outcome.winner,
        refund: refunded.optional(), // It may have been skipped.
    }));

    let checkout = Registry::new()
        .module(shop()?)
        .function(SAME_ORDER, "1", same_order)
        .load(&doc.build()?)?;
    let runtime = LocalRuntime::builder()
        .op(CHARGE, charge)
        .op(REFUND, refund)
        .build()?;
    let order = |id: &str| Order { order: id.into() };

    let run = runtime.start(&checkout, order("A-1")).await?;
    run.send_input(SHIPPED, &order("A-1")).await?;
    println!("{:?}", run.output::<Outcome>().await?);
    // Outcome { winner: "shipped", refund: None }

    let run = runtime.start(&checkout, order("A-2")).await?;
    run.send_input(WITHDRAWN, &order("A-2")).await?;
    println!("{:?}", run.output::<Outcome>().await?);
    // Outcome { winner: "withdrawn", refund: Some(Refunded { refund: "re_ch_A-2" }) }
    let steps = run.state().await?.steps;
    let lost = &steps["outcome-shipped"];
    println!("{} by {:?}", lost.phase.as_str(), lost.by.as_deref());
    // cancelled by Some("outcome-withdrawn")
    Ok(())
}
