//! A process that dies after the provider charged, and before the answer was
//! written, leaves a call that nobody knows the outcome of. `idempotent_op`
//! says that it may be made again: the next process does, with the same key,
//! and a provider that charges once for each key does not charge twice.
//! `cargo run --example an-op-made-once`

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use corbits_core::modules::{InvalidModule, ModuleOf, OpEvent, OpName, StateName};
use corbits_core::ports::driven::PortContext;
use corbits_core::{DirectorError, DirectorFn, Draft, Failure, LocalRuntime, On, Shaped, Stores};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

#[derive(Serialize, Deserialize, Shaped)]
struct Amount {
    cents: u32,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charge {
    id: String,
}

/// What the run asked to be charged, in all.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Asked {
    cents: u32,
}

const PAYMENTS: StateName<Asked> = StateName::new("payments");
const CHARGE: OpName<Amount, Charge> = OpName::new("payments", "charge");

fn pay(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => run.call_op(CHARGE, &Amount { cents: 500 }),
        On::OpReply(reply) => run.complete(reply.read(CHARGE)?.id),
        _ => {}
    }
    Ok(())
}

fn order() -> Result<DirectorFn, InvalidModule> {
    let payments = ModuleOf::new(PAYMENTS, 1).idempotent_op(CHARGE, |asked, event| {
        if let OpEvent::Asked { input, .. } = event {
            asked.cents += input.cents;
        }
    });
    Ok(DirectorFn::new("order", "1", pay).module(payments.build()?))
}

/// It makes one charge for each key, however often it is asked.
#[derive(Default)]
struct Provider(Mutex<BTreeMap<String, String>>);

impl Provider {
    fn charge(&self, key: Option<String>) -> Charge {
        let mut charges = self.0.lock().expect("no charge panics");
        let next = format!("ch_{}", charges.len() + 1);
        let id = charges.entry(key.unwrap_or_default()).or_insert(next);
        Charge { id: id.clone() }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let provider = Arc::new(Provider::default());
    let charged = Arc::new(Notify::new());
    let stores = Stores::in_memory();

    // The provider charges, and the process dies before the answer is written.
    let (asked, told) = (provider.clone(), charged.clone());
    let dies = move |_: Amount, context: PortContext| {
        asked.charge(context.key);
        told.notify_one();
        std::future::pending::<Result<Charge, Failure>>()
    };
    let first = LocalRuntime::builder()
        .stores(stores.clone())
        .op(CHARGE, dies)
        .build()?;
    let run = first.start(&order()?, ()).run_id("order-7").await?;
    charged.notified().await;
    println!("{:?}", run.report().await?.status); // Running
    first.shutdown().await;

    let asked = provider.clone();
    let answers = move |_: Amount, context: PortContext| {
        let charge = asked.charge(context.key);
        async { Ok::<_, Failure>(charge) }
    };
    let second = LocalRuntime::builder()
        .stores(stores)
        .director(order()?)
        .op(CHARGE, answers)
        .build()?;
    let run = second.open("order-7").await?;
    println!("{}", run.output::<String>().await?); // ch_1
    println!("{}", provider.0.lock().unwrap().len()); // 1
    println!("{:?}", run.state().await?.module_state(PAYMENTS)?); // Asked { cents: 500 }
    Ok(())
}
