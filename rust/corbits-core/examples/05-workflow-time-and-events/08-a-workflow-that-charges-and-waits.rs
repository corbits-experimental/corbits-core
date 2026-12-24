//! A module (`10-under-the-hood/02-module`) puts one kind of outside work
//! under one name: ops the run calls, and inputs pushed in from outside.
//! `flow.call_op` calls an op, and is tried again as any step is, and
//! `flow.receive` waits for an input, here a payment provider's webhook. The
//! provider may send word of a card that was declined first, so the function
//! receives until one says paid.
//! `cargo run --example a-workflow-that-charges-and-waits`

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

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

/// What the module keeps of a run: how often the provider sent word.
#[derive(Default, Serialize, Deserialize)]
struct Payments {
    settled: u32,
}

const PAYMENTS: StateName<Payments> = StateName::new("payments");
const CHARGE: OpName<Charge, Charged> = OpName::new("payments", "charge");
const SETTLED: InputName<Settled> = InputName::new("payments", "settled");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(PAYMENTS, 1)
        // The provider charges once for each key, so to call again is safe.
        .idempotent_op(CHARGE, |_, _| {})
        .input(SETTLED, |payments, _| payments.settled += 1)
        .build()
}

async fn checkout(flow: Flow, charge: Charge) -> Result<Settled, Failure> {
    let wait = Duration::from_millis(10);
    flow.call_op(CHARGE, &charge).retry(2, wait).await?;
    loop {
        let settled = flow.receive(SETTLED).await?;
        if settled.paid {
            return Ok(settled);
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let checkout = Workflow::new("checkout", "1", checkout).module(payments()?);
    let calls = Arc::new(AtomicU32::new(0));
    let called = calls.clone();
    let runtime = LocalRuntime::builder()
        .op(CHARGE, move |_: Charge| {
            let first = called.fetch_add(1, Ordering::SeqCst) == 0;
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
    let waiting = run.settled().await?;
    println!("{:?}", waiting.waiting_on); // Some(Input)
    println!("charged at call {}", calls.load(Ordering::SeqCst)); // charged at call 2

    // The webhook hands on the provider's own id, so one that is delivered
    // again is taken once.
    for (id, paid) in [("evt_1", false), ("evt_2", true)] {
        let charge = "ch_1".into();
        run.send_input_as(id, SETTLED, &Settled { charge, paid })
            .await?;
    }
    println!("{:?}", run.output::<Settled>().await?); // Settled { charge: "ch_1", paid: true }
    let payments = run.state().await?.module_state(PAYMENTS)?;
    println!("{} inputs", payments.settled); // 2 inputs
    Ok(())
}
