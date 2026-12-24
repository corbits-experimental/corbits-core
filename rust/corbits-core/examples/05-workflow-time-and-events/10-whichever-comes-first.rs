//! Two inputs race: the warehouse ships the order, or the customer withdraws
//! it. The loser is let go, and stops waiting. A withdrawal that wins is
//! refunded, in its own arm of a `match`. That is not a cancel of the run,
//! which stops everything and does nothing more.
//! `cargo run --example whichever-comes-first`

use std::sync::Arc;

use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::workflow::{race, Either};
use corbits_core::{Failure, Flow, LocalRuntime, Shaped, Workflow};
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

#[derive(Debug, Serialize, Deserialize)]
enum Outcome {
    Shipped,
    Withdrawn(Refunded),
}

const SHOP: StateName<()> = StateName::new("shop");
const CHARGE: OpName<Order, Charged> = OpName::new("shop", "charge");
const REFUND: OpName<Charged, Refunded> = OpName::new("shop", "refund");
const SHIPPED: InputName<Order> = InputName::new("shop", "shipped");
const WITHDRAWN: InputName<Order> = InputName::new("shop", "withdrawn");

fn shop() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(SHOP, 1)
        .op(CHARGE, |(), _| {})
        .op(REFUND, |(), _| {})
        .input(SHIPPED, |(), _| {})
        .input(WITHDRAWN, |(), _| {})
        .build()
}

/// Waits for word of this order, and lets that of any other pass by.
async fn word_of(flow: &Flow, input: InputName<Order>, order: &Order) -> Result<(), Failure> {
    while flow.receive(input).await?.order != order.order {}
    Ok(())
}

async fn checkout(flow: Flow, order: Order) -> Result<Outcome, Failure> {
    let charged = flow.call_op(CHARGE, &order).await?;
    let shipped = word_of(&flow, SHIPPED, &order);
    let withdrawn = word_of(&flow, WITHDRAWN, &order);
    match race(shipped, withdrawn).await {
        Either::Left(shipped) => shipped.map(|()| Outcome::Shipped),
        Either::Right(withdrawn) => {
            withdrawn?;
            let refunded = flow.call_op(REFUND, &charged).await?;
            Ok(Outcome::Withdrawn(refunded))
        }
    }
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
    let checkout = Workflow::new("checkout", "1", checkout).module(shop()?);
    let runtime = LocalRuntime::builder()
        .op(CHARGE, charge)
        .op(REFUND, refund)
        .build()?;
    let order = |id: &str| Order { order: id.into() };

    let run = runtime.start(&checkout, order("A-1")).await?;
    run.send_input(SHIPPED, &order("A-1")).await?;
    println!("{:?}", run.output::<Outcome>().await?); // Shipped

    let run = runtime.start(&checkout, order("A-2")).await?;
    run.send_input(WITHDRAWN, &order("A-2")).await?;
    println!("{:?}", run.output::<Outcome>().await?); // Withdrawn(Refunded { refund: "re_ch_A-2" })
    Ok(())
}
