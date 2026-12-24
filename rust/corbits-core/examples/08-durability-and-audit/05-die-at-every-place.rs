//! A test that kills the process at every place it can die. `crash` starts a
//! run in one runtime, stops it dead at the n-th write to the log, and has a
//! second runtime go on. The charge says it is `idempotent`, so it is made
//! again when its process died during it, and the bank knows the order: no
//! customer pays twice. `cargo run --example die-at-every-place`

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use corbits_core::testing::{crash, DiesAt};
use corbits_core::{tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Run, Workflow};

/// The orders that were paid for, and how often the bank was asked.
#[derive(Default)]
struct Bank {
    paid: BTreeSet<String>,
    asked: usize,
}

/// Charges the customer of an order, once however often it is called.
#[tool]
fn charge(#[with] bank: Arc<Mutex<Bank>>, order: String) -> String {
    let mut bank = bank.lock().unwrap();
    bank.asked += 1;
    let receipt = format!("R-{order}");
    bank.paid.insert(order);
    receipt
}

async fn order(flow: Flow, id: String) -> Result<String, Failure> {
    let receipt = flow.call(charge { order: id }).idempotent().await?;
    flow.ask(Gate::approval("warehouse")).approved().await?;
    Ok(receipt)
}

/// Does what the warehouse does, in the first process or in the second.
async fn warehouse(run: Run) {
    // There is no gate where the one that died was given the answer.
    if let Ok(gate) = run.gate("warehouse").await {
        let _ = run.answer(&gate, GateAnswer::approved()).await;
    }
}

// The clock is tokio's, paused, so a lease runs out in no time. A test of yours
// is `#[tokio::test(start_paused = true)]`.
#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() {
    let (mut places, mut asked_twice) = (0, 0);
    for dies_at in [DiesAt::Before, DiesAt::After] {
        for write in 1.. {
            let bank = Arc::new(Mutex::new(Bank::default()));
            let orders = Workflow::new("shop/order", "1", order).tool(charge::tool(bank.clone()));
            let at = dies_at(write);
            let ended = crash(at, LocalRuntime::builder, &orders, "o-1", warehouse).await;
            // It was over before the process was to die: every place was tried.
            let Some((report, _)) = ended else { break };

            assert_eq!(report.output, Some("R-o-1".into()), "{at:?}");
            let bank = bank.lock().unwrap();
            assert_eq!(bank.paid.len(), 1);
            places += 1;
            asked_twice += usize::from(bank.asked == 2);
        }
    }
    println!("died at {places} places, and each order was paid once");
    // died at 8 places, and each order was paid once
    println!("the bank was asked twice at {asked_twice} of them"); // the bank was asked twice at 1 of them
}
