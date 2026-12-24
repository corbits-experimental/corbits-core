//! A log with a module's events stays readable by anyone. `read_run` without
//! the module folds the same built-in state as with it, and names in `unknown`
//! the modules that the reader does not hold. To run a director is another
//! matter: a runtime that serves no op of its module will not start it, and
//! says so. `cargo run --example read-without-the-module`

use std::sync::Arc;

use corbits_core::modules::{read_run, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::{json, DirectorError, DirectorFn, Draft, LocalRuntime, On, Shaped};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Shaped)]
struct Amount {
    cents: u32,
}

const CHARGE: OpName<Amount, String> = OpName::new("payments", "charge");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    // It keeps no state, only declares the op.
    let payments = StateName::<()>::new("payments");
    ModuleOf::new(payments, 1).op(CHARGE, |(), _| {}).build()
}

fn pay(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => run.call_op(CHARGE, &Amount { cents: 500 }),
        On::OpReply(reply) => run.complete(reply.read(CHARGE)?),
        _ => {}
    }
    Ok(())
}

async fn charge(_: Amount) -> Result<String, String> {
    Ok("ch_1".into())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let order = DirectorFn::new("order", "1", pay).module(payments()?);
    let runtime = LocalRuntime::builder().op(CHARGE, charge).build()?;
    let run = runtime.start(&order, ()).await?;
    run.ended().await?;

    let events = run.events().await?;
    let log: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    let without = read_run(&log, &[])?;
    println!("{:?}", without.state.status.status); // Completed
    for module in &without.unknown {
        println!("{} {}", module.name, module.version); // payments 1
    }
    let with = read_run(&log, &[&*payments()?])?;
    println!("{}", with.state.status == without.state.status); // true

    let serves_none = LocalRuntime::builder().build()?;
    let refused = serves_none.start(&order, ()).await;
    println!("{}", refused.err().ok_or("it is refused")?);
    // director order may call payments:charge, and nothing given serves it
    Ok(())
}
