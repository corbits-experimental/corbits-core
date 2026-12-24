//! An order as a saga, with no model: seven steps, two of them at once, each
//! with its own retries and time limit, and undone in reverse when one fails
//! for good. `cargo run --example order-saga`
//!
//! It prints:
//!
//! ```text
//!   packed o-1 from the lamps of o-1
//!   shipped o-1, 800 g, as T-o-1
//!   mailed the customer of o-1
//! o-1: R-o-1 as T-o-1
//!   released o-2
//! o-2: the run failed: card-declined: over the limit
//! ```

use std::time::Duration;

use corbits_core::workflow::{Given, Step};
use corbits_core::{tool, Arguments, Failure, Flow, LocalRuntime, Tool, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
struct Order {
    id: String,
    item: String,
    cents: u32,
}

/// What the shop gives back for an order that went through.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Shipped {
    receipt: String,
    tracking: String,
}

const SECOND: Duration = Duration::from_secs(1);
const MINUTE: Duration = Duration::from_secs(60);
/// A declined card or a wrong order is not worth another try.
const FINAL: [&str; 3] = ["invalid-order", "out-of-stock", "card-declined"];

async fn order(flow: Flow, order: Order) -> Result<Shipped, Failure> {
    let id = || order.id.clone();
    let cents = order.cents;
    flow.call(validate { cents }).await?;

    // Each step below is told the order it is for, so whoever does it can
    // tell a repeat: one that timed out or whose process died is made again.
    let shelf = flow
        .call(reserve {
            order: id(),
            item: order.item.clone(),
        })
        .idempotent()
        .retry(3, SECOND)
        .unless(FINAL)
        .undo(|_| undo(&flow, release { order: id() }))
        .await?;

    let receipt = flow
        .call(charge { order: id(), cents })
        .idempotent()
        .retry(3, 10 * SECOND)
        .unless(FINAL)
        .timeout(30 * SECOND)
        .undo(|receipt| {
            undo(
                &flow,
                refund {
                    order: id(),
                    receipt,
                },
            )
        })
        .await?;

    let (grams, tracking) = tokio::try_join!(
        flow.call(pack { order: id(), shelf })
            .idempotent()
            .retry(2, SECOND)
            .undo(|_| undo(&flow, unpack { order: id() })),
        flow.call(label { order: id() })
            .idempotent()
            .retry(5, SECOND)
            .timeout(5 * SECOND)
            .undo(|_| undo(&flow, void_label { order: id() })),
    )?;

    flow.call(ship {
        order: id(),
        grams,
        tracking: tracking.clone(),
    })
    .idempotent()
    .retry(2, MINUTE)
    .unless(FINAL)
    .timeout(60 * MINUTE)
    .undo(|_| undo(&flow, recall { order: id() }))
    .await?;

    flow.call(notify { order: id() }).retry(3, MINUTE).await?;
    Ok(Shipped { receipt, tracking })
}

fn undo<A: Arguments>(flow: &Flow, call: A) -> Step<A::Output> {
    flow.call(call).retry(3, 30 * SECOND).timeout(30 * SECOND)
}

/// Refuses an order that makes no sense.
#[tool]
fn validate(cents: u32) -> Result<(), Failure> {
    if cents == 0 {
        return Err(Failure::new("invalid-order", "it costs nothing"));
    }
    Ok(())
}

/// Reserves stock, and answers its shelf.
#[tool]
fn reserve(order: String, item: String) -> String {
    format!("{item}s of {order}")
}

/// Charges the card, and answers the receipt's number.
#[tool]
fn charge(order: String, cents: u32) -> Result<String, Failure> {
    if cents > 100_000 {
        return Err(Failure::new("card-declined", "over the limit"));
    }
    Ok(format!("R-{order}"))
}

/// Packs an order, and answers its weight.
#[tool]
fn pack(order: String, shelf: String) -> u32 {
    println!("  packed {order} from the {shelf}");
    800
}

/// Prints a label, and answers its tracking number.
#[tool]
fn label(order: String) -> String {
    format!("T-{order}")
}

/// Hands a parcel to the carrier.
#[tool]
fn ship(order: String, grams: u32, tracking: String) {
    println!("  shipped {order}, {grams} g, as {tracking}");
}

/// Mails the customer.
#[tool]
fn notify(order: String) {
    println!("  mailed the customer of {order}");
}

/// Undoes `reserve`.
#[tool]
fn release(order: String) {
    println!("  released {order}");
}

/// Undoes `charge`, by the receipt where there is one: a charge that timed
/// out may have been made all the same, and only the order says which it was.
#[tool]
fn refund(order: String, receipt: Given<String>) {
    println!("  refunded {}", receipt.known().unwrap_or(order));
}

/// Undoes `pack`.
#[tool]
fn unpack(order: String) {
    println!("  unpacked {order}");
}

/// Undoes `label`.
#[tool]
fn void_label(order: String) {
    println!("  voided the label of {order}");
}

/// Undoes `ship`.
#[tool]
fn recall(order: String) {
    println!("  recalled {order}");
}

fn saga(tools: Vec<Tool>) -> Workflow {
    Workflow::new("shop/order-saga", "1", order).tools(tools)
}

fn shop() -> Vec<Tool> {
    vec![
        validate::tool(),
        reserve::tool(),
        charge::tool(),
        pack::tool(),
        label::tool(),
        ship::tool(),
        notify::tool(),
        release::tool(),
        refund::tool(),
        unpack::tool(),
        void_label::tool(),
        recall::tool(),
    ]
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let saga = saga(shop());
    for (id, cents) in [("o-1", 4_000), ("o-2", 400_000)] {
        let order = Order {
            id: id.into(),
            item: "lamp".into(),
            cents,
        };
        let run = runtime.start(&saga, order).run_id(id).await?;
        match run.output::<Shipped>().await {
            Ok(shipped) => println!("{id}: {} as {}", shipped.receipt, shipped.tracking),
            Err(why) => println!("{id}: {why}"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use corbits_core::json;
    use corbits_core::testing::{tokio_clock, TestRun};

    use super::*;

    fn lamp() -> Order {
        Order {
            id: "o-1".into(),
            item: "lamp".into(),
            cents: 4_000,
        }
    }

    fn charging() -> TestRun {
        let mut run = TestRun::start(saga(shop()), lamp());
        run.tool_replies(validate::TOOL, ());
        run.tool_replies(reserve::TOOL, "shelf a".to_string());
        run
    }

    fn paid() -> TestRun {
        let mut run = charging();
        run.tool_replies(charge::TOOL, "R-1".to_string());
        run
    }

    fn calls(run: &TestRun) -> Vec<&str> {
        run.tool_calls().iter().map(|c| c.name.as_str()).collect()
    }

    fn down() -> Failure {
        Failure::new("down", "no answer")
    }

    #[test]
    fn an_order_goes_through_with_two_steps_at_once() {
        let mut run = paid();
        assert_eq!(calls(&run), ["pack", "label"]);
        run.tool_replies(label::TOOL, "T-1".to_string());
        assert_eq!(calls(&run), ["pack"], "ship waits for both");
        run.tool_replies(pack::TOOL, 800);
        run.tool_replies(ship::TOOL, ());
        run.tool_replies(notify::TOOL, ());
        let shipped = Shipped {
            receipt: "R-1".into(),
            tracking: "T-1".into(),
        };
        assert_eq!(run.output(), Ok(shipped));
    }

    #[test]
    fn a_step_is_tried_again_after_a_longer_wait_each_time() {
        let mut run = charging();
        run.tool_fails(charge::TOOL, down());
        run.pass(Duration::from_secs(9));
        assert!(calls(&run).is_empty());
        run.pass(SECOND);
        run.tool_fails(charge::TOOL, down());
        run.pass(Duration::from_secs(19));
        assert!(calls(&run).is_empty());
        run.pass(SECOND);
        run.tool_replies(charge::TOOL, "R-1".to_string());
        assert_eq!(calls(&run), ["pack", "label"]);
    }

    #[test]
    fn a_declined_card_is_not_charged_again_and_frees_the_stock() {
        let mut run = charging();
        run.tool_fails(charge::TOOL, Failure::new("card-declined", "no"));
        assert_eq!(calls(&run), ["release"]);
        run.tool_replies(release::TOOL, ());
        let why = run.output::<Shipped>().unwrap_err();
        assert_eq!(why.code(), Some("card-declined"));
    }

    #[test]
    fn what_was_done_is_undone_in_reverse() {
        let mut run = paid();
        run.tool_replies(pack::TOOL, 800);
        run.tool_replies(label::TOOL, "T-1".to_string());
        run.tool_fails(ship::TOOL, down());
        run.pass(Duration::from_secs(60));
        run.tool_fails(ship::TOOL, down());
        for undo in [void_label::NAME, unpack::NAME, refund::NAME, release::NAME] {
            assert_eq!(calls(&run), [undo]);
            run.tool_replies(undo, ());
        }
        assert_eq!(
            run.output::<Shipped>().unwrap_err().code(),
            Some("down"),
            "the first failure is the run's"
        );
    }

    #[test]
    fn a_step_beside_the_lost_one_settles_before_it_is_undone() {
        let mut run = paid();
        run.tool_fails(pack::TOOL, down());
        run.pass(SECOND);
        run.tool_fails(pack::TOOL, down());
        assert_eq!(calls(&run), ["label"]);
        run.tool_replies(label::TOOL, "T-1".to_string());
        assert_eq!(calls(&run), ["void_label"]);
    }

    #[test]
    fn an_undo_that_fails_is_told_and_stops_no_other() {
        let mut run = paid();
        run.tool_replies(pack::TOOL, 800);
        run.tool_replies(label::TOOL, "T-1".to_string());
        run.tool_fails(ship::TOOL, Failure::new("card-declined", "customs"));
        run.tool_replies(void_label::TOOL, ());
        run.tool_replies(unpack::TOOL, ());
        for wait in [30, 60, 0] {
            run.tool_fails(refund::TOOL, down());
            run.pass(Duration::from_secs(wait));
        }
        run.tool_replies(release::TOOL, ());
        let why = run.output::<Shipped>().unwrap_err();
        assert_eq!(why.code(), Some("not-undone"));
        assert!(why.message.contains("undone: charge"), "{why}");
    }

    #[test]
    fn a_charge_that_times_out_for_good_is_refunded() {
        let mut run = charging();
        run.pass(Duration::from_secs(30 + 10 + 30 + 20 + 30));
        // The three calls no one answered are in flight still, and a refund
        // that came before its charge would be none.
        for _ in 0..3 {
            assert!(!calls(&run).contains(&"refund"));
            run.tool_replies(charge::TOOL, "R-1".to_string());
        }
        let refund = &run.tool_calls()[0].arguments;
        assert_eq!(refund["receipt"], "R-1", "it came late, and came");
        run.tool_replies(refund::TOOL, ());
        run.tool_replies(release::TOOL, ());
        assert_eq!(run.output::<Shipped>().unwrap_err().code(), Some("timeout"));
    }

    /// The tools of the shop, but for the one of this name, which hangs; and
    /// what was called, in order.
    fn hanging(name: &'static str) -> (Workflow, Arc<Mutex<Vec<String>>>) {
        let called = Arc::new(Mutex::new(Vec::new()));
        let tools = shop().into_iter().map(|tool| {
            let (called, definition) = (called.clone(), tool.definition().clone());
            let shape = corbits_core::Shape::object();
            let of = definition.name.clone();
            Tool::with_shape(of, "", shape, move |given| {
                called.lock().unwrap().push(given.call.name.clone());
                let tool = tool.clone();
                async move {
                    if given.call.name == name {
                        std::future::pending::<()>().await;
                    }
                    let result = tool.call(given.call, given.context).await;
                    match result.error {
                        Some(why) => Err(Failure::new(&why.code, why.message)),
                        None => Ok(json!(result.content)),
                    }
                }
            })
        });
        let tools = tools.collect();
        (saga(tools), called)
    }

    #[tokio::test(start_paused = true)]
    async fn a_shipper_that_hangs_does_not_hang_the_order() {
        let runtime = LocalRuntime::builder()
            .clock(tokio_clock("2026-03-02T09:00:00Z"))
            .build()
            .unwrap();
        let (saga, called) = hanging("ship");
        let run = runtime.start(&saga, lamp()).await.unwrap();
        let why = tokio::time::timeout(Duration::from_secs(30_000), run.output::<Shipped>());
        let why = why.await.expect("the run ends").unwrap_err();
        assert_eq!(why.code(), Some("timeout"), "{why}");
        let called = called.lock().unwrap();
        let undone = [
            "ship",
            "ship",
            "recall",
            "void_label",
            "unpack",
            "refund",
            "release",
        ];
        assert!(called.ends_with(&undone.map(String::from)), "{called:?}");
    }
}
