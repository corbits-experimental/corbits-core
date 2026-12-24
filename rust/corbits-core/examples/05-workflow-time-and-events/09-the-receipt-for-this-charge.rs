//! Two orders are paid at once, and the provider tells every run of every
//! receipt. The function knows its own charge, so it receives until the
//! receipt is of that one: an `if` in a loop is all it takes.
//! `cargo run --example the-receipt-for-this-charge`

use std::sync::Arc;

use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::{Failure, Flow, LocalRuntime, Shaped, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Charge {
    cents: u32,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charged {
    charge: String,
}

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Settled {
    charge: String,
    paid: bool,
}

const PAYMENTS: StateName<()> = StateName::new("payments");
const CHARGE: OpName<Charge, Charged> = OpName::new("payments", "charge");
const SETTLED: InputName<Settled> = InputName::new("payments", "settled");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(PAYMENTS, 1)
        .idempotent_op(CHARGE, |(), _| {})
        .input(SETTLED, |(), _| {})
        .build()
}

async fn checkout(flow: Flow, charge: Charge) -> Result<Settled, Failure> {
    let Charged { charge } = flow.call_op(CHARGE, &charge).await?;
    loop {
        let settled = flow.receive(SETTLED).await?;
        if settled.charge == charge && settled.paid {
            return Ok(settled);
        }
    }
}

async fn charge(_: Charge) -> Result<Charged, Failure> {
    let charge = "ch_7".into();
    Ok(Charged { charge })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let checkout = Workflow::new("checkout", "1", checkout).module(payments()?);
    let runtime = LocalRuntime::builder().op(CHARGE, charge).build()?;
    let run = runtime.start(&checkout, Charge { cents: 500 }).await?;

    // Another charge's receipt, then this one's.
    for (id, charge) in [("evt_1", "ch_3"), ("evt_2", "ch_7")] {
        let charge = charge.into();
        let settled = Settled { charge, paid: true };
        run.send_input_as(id, SETTLED, &settled).await?;
    }
    println!("{:?}", run.output::<Settled>().await?); // Settled { charge: "ch_7", paid: true }
    Ok(())
}
