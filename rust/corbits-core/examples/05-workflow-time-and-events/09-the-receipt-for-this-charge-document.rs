//! The checkout of `09-the-receipt-for-this-charge` as a document. A
//! `receive` takes an `input` like any step, and the function that `accepts`
//! one is given both: what came, and what the step waits for.
//! `cargo run --example the-receipt-for-this-charge-document`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use std::sync::Arc;

use corbits_core::document::{call_op, receive, DocumentBuilder, FunctionName, Registry};
use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::{Failure, LocalRuntime, Shaped};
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
const SETTLES: FunctionName<(Settled, String), bool> = FunctionName::new("settles");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(PAYMENTS, 1)
        .idempotent_op(CHARGE, |(), _| {})
        .input(SETTLED, |(), _| {})
        .build()
}

fn settles(settled: Settled, charge: String) -> bool {
    settled.charge == charge && settled.paid
}

async fn charge(_: Charge) -> Result<Charged, Failure> {
    let charge = "ch_7".into();
    Ok(Charged { charge })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("checkout");
    let charged = doc.add("charge", call_op(CHARGE));
    let paid = receive(SETTLED).accepts(SETTLES).input(&charged.charge);
    let paid = doc.add("paid", paid);
    doc.output(&paid);

    let checkout = Registry::new()
        .module(payments()?)
        .function(SETTLES, "1", settles)
        .load(&doc.build()?)?;
    let runtime = LocalRuntime::builder().op(CHARGE, charge).build()?;
    let run = runtime.start(&checkout, Charge { cents: 500 }).await?;

    // Another charge's receipt, then this one's.
    for (id, charge) in [("evt_1", "ch_3"), ("evt_2", "ch_7")] {
        let charge = charge.into();
        let settled = Settled { charge, paid: true };
        run.send_input_as(id, SETTLED, &settled).await?;
    }
    println!("{:?}", run.output::<Settled>().await?); // Settled { charge: "ch_7", paid: true }

    // The step says which input it took.
    let steps = run.state().await?.steps;
    println!("{:?}", steps["paid"].input_id.as_deref()); // Some("payments:evt_2")
    Ok(())
}
