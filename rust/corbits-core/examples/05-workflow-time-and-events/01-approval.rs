//! An order a manager approves, with no model: stock is reserved, the
//! manager has a day to answer, and when the answer is no or none comes the
//! order fails, which undoes the reservation. `cargo run --example approval`
//!
//! It prints:
//!
//! ```text
//! shipping r-lamp
//! released r-desk
//! the run failed: denied: over budget
//! ```

use std::time::Duration;

use corbits_core::workflow::Given;
use corbits_core::{json, tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Shaped, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    item: String,
    euros: u32,
}

#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Reservation {
    id: String,
}

const MANAGER: &str = "manager";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Reserves stock.
#[tool]
fn reserve(item: String) -> Reservation {
    let id = format!("r-{item}");
    Reservation { id }
}

/// Lets reserved stock go. Nothing is known of it when nobody knows whether it
/// was reserved, as when a process died while it was.
#[tool]
fn release(held: Given<Reservation>) {
    match held.known() {
        Some(held) => println!("released {}", held.id),
        None => println!("looked for stock to release"),
    }
}

async fn order(flow: Flow, order: Order) -> Result<Reservation, Failure> {
    let manager = Gate::approval(MANAGER)
        .request(json!(order))
        .expires_after(DAY);

    let item = order.item;
    let held = flow
        .call(reserve { item })
        .undo(|held| release { held })
        .await?;
    flow.ask(manager).approved().await?;
    Ok(held)
}

fn approval() -> Workflow {
    Workflow::new("shop/order-approval", "1", order).tools([reserve::tool(), release::tool()])
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let orders = approval();
    let order = |item: &str| Order {
        item: item.into(),
        euros: 900,
    };

    let run = runtime
        .start(&orders, order("lamp"))
        .run_id("order-17")
        .await?;
    let gate = run.gate(MANAGER).await?;
    run.answer(&gate, GateAnswer::approved()).await?;
    let held: Reservation = run.output().await?;
    println!("shipping {}", held.id);

    let run = runtime.start(&orders, order("desk")).await?;
    let gate = run.gate(MANAGER).await?;
    let no = GateAnswer::denied("over budget");
    run.answer(&gate, no).await?;
    println!("{}", run.output::<Reservation>().await.unwrap_err());
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    fn asked() -> TestRun {
        let order = Order {
            item: "lamp".into(),
            euros: 900,
        };
        let mut run = TestRun::start(approval(), order);
        run.tool_replies(reserve::TOOL, Reservation { id: "r-1".into() });
        run
    }

    #[test]
    fn an_approved_order_completes_with_its_reservation() {
        let mut run = asked();
        run.answer(MANAGER, GateAnswer::approved());
        assert_eq!(run.output(), Ok(Reservation { id: "r-1".into() }));
    }

    #[test]
    fn an_order_no_one_answers_lets_its_stock_go() {
        let mut run = asked();
        run.pass(DAY - Duration::from_secs(1));
        assert!(run.tool_calls().is_empty());

        run.pass(Duration::from_secs(1));
        assert_eq!(run.tool_calls()[0].name, "release");
        run.tool_replies(release::TOOL, ());
        let why = run.output::<Reservation>().unwrap_err();
        assert_eq!(why.code(), Some("timeout"));
    }

    #[test]
    fn an_order_out_of_stock_fails_as_the_tool_did() {
        let order = Order {
            item: "lamp".into(),
            euros: 900,
        };
        let mut run = TestRun::start(approval(), order);
        run.tool_fails(reserve::TOOL, Failure::new("out-of-stock", "no lamps"));
        let why = run.output::<Reservation>().unwrap_err();
        assert_eq!(why.code(), Some("out-of-stock"));
    }
}
