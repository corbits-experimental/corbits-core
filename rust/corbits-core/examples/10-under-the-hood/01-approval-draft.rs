//! `05-workflow-time-and-events/01-approval`, written against the protocol: a
//! function of what the run is told next. `cargo run --example approval-draft`
//!
//! It prints:
//!
//! ```text
//! shipping r-lamp
//! released r-desk
//! the run failed: not-approved: no manager approved the order
//! ```

use std::time::Duration;

use corbits_core::{
    json, tool, DirectorError, DirectorFn, Draft, Failure, Gate, GateAnswer, LocalRuntime, On,
    Shaped, StepName,
};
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

const RESERVED: StepName<Reservation> = StepName::new("reserved");
const MANAGER: &str = "manager";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Reserves stock.
#[tool]
fn reserve(item: String) -> Reservation {
    let id = format!("r-{item}");
    Reservation { id }
}

/// Lets reserved stock go.
#[tool]
fn release(id: String) {
    println!("released {id}");
}

fn decide(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => {
            let Order { item, .. } = run.input()?;
            run.call(reserve { item });
        }
        On::ToolReply(reserve::NAME, reply) => {
            run.keep(RESERVED, &reply.read(reserve::TOOL)?);
            let order: Order = run.input()?;
            run.open_gate(
                Gate::approval(MANAGER)
                    .request(json!(order))
                    .expires_after(DAY),
            );
        }
        On::Answer(gate, answer) => {
            run.close_gate(gate);
            let held = run.kept(RESERVED)?;
            if answer.is_approved() {
                run.complete(held);
            } else {
                run.call(release { id: held.id });
            }
        }
        On::Expired(gate) => {
            run.close_gate(gate);
            let held = run.kept(RESERVED)?;
            run.call(release { id: held.id });
        }
        On::ToolReply(release::NAME, reply) => {
            reply.read(release::TOOL)?;
            run.fail(Failure::new(
                "not-approved",
                "no manager approved the order",
            ));
        }
        _ => {}
    }
    Ok(())
}

fn approval() -> DirectorFn {
    DirectorFn::new("shop/order-approval", "1", decide).tools([reserve::tool(), release::tool()])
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
        assert_eq!(why.code(), Some("not-approved"));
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
