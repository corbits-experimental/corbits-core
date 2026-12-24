//! An order as a document that Rust makes: stock is reserved, a manager has a
//! day to answer, a yes charges the card, and a charge that fails for good
//! lets the stock go. `cargo run --example document-built`
//!
//! It prints:
//!
//! ```text
//! flowchart LR
//!   n0["shelf: tool reserve"]
//!   n1["answer: race manager, nobody"]
//!   n2{{"paid: tool charge"}}
//!   n1 --> n2
//!   n2 -. fails .-> n3
//!   n3["release: tool release"]
//!   n2 --> n3
//!   n0 --> n3
//!   n4{{"let_go: tool release"}}
//!   n1 --> n4
//!   n0 --> n4
//!
//! yes: R-A-1
//! released lamp of A-1: a no
//! no: not approved
//! ```

use std::time::Duration;

use corbits_core::document::{
    call, race, wait, DocumentBuilder, InvalidDocument, Later, LoadedDocument, Registry,
};
use corbits_core::{
    json, tool, Failure, GateAnswer, LocalRuntime, Shaped, ToolAnswer, WorkflowDocument,
};
use serde::{Deserialize, Serialize};

const SECOND: Duration = Duration::from_secs(1);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    id: String,
    item: String,
    cents: u32,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Payment {
    number: String,
}

/// Sets the goods aside, and answers their shelf.
#[tool]
fn reserve(order: String, item: String) -> String {
    format!("{item} of {order}")
}

/// Puts the goods back.
#[tool]
fn release(shelf: String, why: Option<String>) {
    println!("released {shelf}: {}", why.unwrap_or("a no".into()));
}

/// Asks the manager, who answers `yes` or `no` when they have the time.
#[tool]
fn ask_manager(order: String, cents: u32) -> ToolAnswer {
    ToolAnswer::ask(json!({ "order": order, "cents": cents }))
}

/// Charges the card.
#[tool]
fn charge(order: String, cents: u32) -> Result<Payment, Failure> {
    if cents > 100_000 {
        return Err(Failure::new("card-declined", "over the limit"));
    }
    let number = format!("R-{order}");
    Ok(Payment { number })
}

fn order() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("shop/order");
    // What a run is started with. `order.id` is where to find the id then.
    let order: Later<Order> = doc.input();

    let goods = call!(reserve {
        order: order.id,
        item: order.item,
    });
    let shelf = doc.add("shelf", goods.retry(3, SECOND));

    // Whoever is first: the manager, or a day.
    let manager = call!(ask_manager {
        order: order.id,
        cents: order.cents,
    });
    let answer = race().racer("manager", manager).racer("nobody", wait(DAY));
    let yes = doc.add("answer", answer).output.equals("yes");

    let paid = call!(charge {
        order: order.id,
        cents: order.cents,
    });
    let paid = paid
        .when(&yes)
        .retry(3, 10 * SECOND)
        .timeout(30 * SECOND)
        .compensate_with("release", |failed| {
            call!(release {
                shelf: shelf,
                why: failed.message,
            })
        });
    let paid = doc.add("paid", paid);

    let let_go = call!(release {
        shelf: shelf,
        why: None,
    });
    doc.add("let_go", let_go.when(yes.not()));

    // `paid` gives nothing where it did not run.
    doc.output(paid.number.or("not approved"));
    doc.build()
}

fn loaded() -> Result<LoadedDocument, Box<dyn std::error::Error>> {
    let registry = Registry::new().tools([
        reserve::tool(),
        release::tool(),
        ask_manager::tool(),
        charge::tool(),
    ]);
    Ok(registry.load(&order()?)?)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("{}", order()?.to_mermaid());

    let order = loaded()?;
    let runtime = LocalRuntime::builder().build()?;
    for said in ["yes", "no"] {
        let given = json!({ "id": "A-1", "item": "lamp", "cents": 900 });
        let run = runtime.start(&order, given).await?;
        let gate = run.gate("answer-manager").await?;
        run.answer(&gate, GateAnswer::content(said)).await?;
        println!("{said}: {}", run.output::<String>().await?);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::document::include_workflow_document;
    use corbits_core::testing::TestRun;

    use super::*;

    fn asked() -> TestRun {
        let given = json!({ "id": "A-1", "item": "lamp", "cents": 900 });
        let mut run = TestRun::start(loaded().unwrap(), given);
        run.tool_replies(reserve::TOOL, "shelf 4".into());
        run.tool_replies(ask_manager::TOOL, ToolAnswer::ask(json!({})));
        run
    }

    /// What another language reads: `defineWorkflow` in TypeScript makes it
    /// too, with the same hash.
    #[test]
    fn it_is_the_file() {
        let file = include_workflow_document!("../documents/built.json");
        assert_eq!(order().unwrap().as_json(), file.as_json());
    }

    #[test]
    fn a_yes_charges_the_card() {
        let mut run = asked();
        run.answer("answer-manager", GateAnswer::content("yes"));
        let number = "R-1".into();
        run.tool_replies(charge::TOOL, Payment { number });
        assert_eq!(run.output(), Ok("R-1".to_owned()));
    }

    #[test]
    fn a_no_and_a_day_of_silence_let_the_stock_go() {
        let mut no = asked();
        no.answer("answer-manager", GateAnswer::content("no"));
        let mut silent = asked();
        silent.pass(DAY);
        for mut run in [no, silent] {
            assert_eq!(run.called(release::TOOL)[0].shelf, "shelf 4");
            run.tool_replies(release::TOOL, ());
            assert_eq!(run.output(), Ok("not approved".to_owned()));
        }
    }

    #[test]
    fn a_declined_card_lets_the_stock_go_and_fails_the_order() {
        let mut run = asked();
        run.answer("answer-manager", GateAnswer::content("yes"));
        for wait in [10, 20, 0] {
            let declined = Failure::new("card-declined", "over the limit");
            run.tool_fails(charge::TOOL, declined);
            run.pass(wait * SECOND);
        }
        let released = run.called(release::TOOL);
        let why = released[0].why.as_deref().unwrap();
        assert!(why.ends_with("over the limit"), "{why}");
        run.tool_replies(release::TOOL, ());
        let why = run.output::<String>().unwrap_err();
        assert_eq!(why.code(), Some("tool-error"));
    }
}
