//! The checkout of `08-a-workflow-that-charges-and-waits` as a document:
//! `call_op` and `receive` name the module's op and input, and `accepts` names
//! the function that lets a declined card pass by.
//! `cargo run --example a-workflow-that-charges-and-waits-document`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use corbits_core::document::{call_op, receive, DocumentBuilder, FunctionName, Registry};
use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::{LocalRuntime, Shaped};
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
const IS_PAID: FunctionName<Settled, bool> = FunctionName::new("is-paid");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(PAYMENTS, 1)
        .idempotent_op(CHARGE, |(), _| {})
        .input(SETTLED, |(), _| {})
        .build()
}

fn is_paid(settled: Settled) -> bool {
    settled.paid
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("checkout");
    let charge = call_op(CHARGE).retry(2, Duration::from_millis(10));
    let charged = doc.add("charge", charge);
    // It reads nothing of the charge, so only `after` has it wait for that.
    let settled = receive(SETTLED).accepts(IS_PAID).after(&charged);
    let settled = doc.add("paid", settled);
    doc.output(&settled);

    let checkout = Registry::new()
        .module(payments()?)
        .function(IS_PAID, "1", is_paid)
        .load(&doc.build()?)?;
    let calls = AtomicU32::new(0);
    let runtime = LocalRuntime::builder()
        .op(CHARGE, move |_: Charge| {
            let first = calls.fetch_add(1, Ordering::SeqCst) == 0;
            async move {
                if first {
                    return Err("provider busy");
                }
                let charge = "ch_1".into();
                Ok(Charged { charge })
            }
        })
        .build()?;

    let run = runtime.start(&checkout, Charge { cents: 500 }).await?;
    run.settled().await?;
    println!("attempt {}", run.state().await?.steps["charge"].attempt); // attempt 2

    for (id, paid) in [("evt_1", false), ("evt_2", true)] {
        let charge = "ch_1".into();
        run.send_input_as(id, SETTLED, &Settled { charge, paid })
            .await?;
    }
    println!("{:?}", run.output::<Settled>().await?); // Settled { charge: "ch_1", paid: true }
    Ok(())
}
