//! A declined card releases what the order reserved, and the order fails
//! with the card's own error. `cargo run --example document-compensate`
//!
//! It prints:
//!
//! ```text
//! Charge { id: "ch_1" }
//! released, since step charge: tool charge answered with an error: card declined
//! the run failed: tool-error: step charge: tool charge answered with an error: card declined
//! ```

use corbits_core::document::{include_workflow_document, LoadedDocument, Registry};
use corbits_core::{json, tool, Failure, LocalRuntime, Shaped};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Charge {
    id: String,
}

/// Sets the goods aside.
#[tool]
fn reserve(cents: u32) -> String {
    format!("held for {cents}")
}

/// Charges the card.
#[tool]
fn charge(cents: u32) -> Result<Charge, Failure> {
    if cents > 10_000 {
        return Err(Failure::new("declined", "card declined"));
    }
    Ok(Charge { id: "ch_1".into() })
}

/// Puts the goods back.
#[tool]
fn release(message: String) {
    println!("released, since {message}");
}

fn order() -> LoadedDocument {
    let order = include_workflow_document!("../documents/compensate.json");
    Registry::new()
        .tools([reserve::tool(), charge::tool(), release::tool()])
        .load(&order)
        .expect("every tool is held")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let order = order();

    let paid = runtime.start(&order, json!({ "cents": 4000 })).await?;
    println!("{:?}", paid.output::<Charge>().await?);

    let declined = runtime.start(&order, json!({ "cents": 40_000 })).await?;
    println!("{}", declined.output::<Charge>().await.unwrap_err());
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::document::{call, tool, DocumentBuilder, Later};
    use corbits_core::testing::TestRun;

    use super::*;

    /// The same document, made by Rust.
    #[test]
    fn a_builder_makes_the_file() {
        let mut doc = DocumentBuilder::new("order");
        let order: Later<charge> = doc.input();
        let reserved = doc.add("reserve", tool(reserve::TOOL));
        let charge = tool(charge::TOOL)
            .after(&reserved)
            .input(&order)
            .compensate_with("release", |failed| {
                call!(release {
                    message: failed.message,
                })
            });
        let charged = doc.add("charge", charge);
        doc.output(&charged);

        let file = include_workflow_document!("../documents/compensate.json");
        assert_eq!(doc.build().unwrap().as_json(), file.as_json());
    }

    #[test]
    fn a_declined_card_releases_the_goods_and_fails_the_order() {
        let mut run = TestRun::start(order(), json!({ "cents": 40_000 }));
        run.tool_replies(reserve::TOOL, "held".into());
        run.tool_fails(charge::TOOL, Failure::new("declined", "card declined"));
        assert!(run.called(release::TOOL)[0]
            .message
            .ends_with("card declined"));

        run.tool_replies(release::TOOL, ());
        let why = run.output::<Charge>().unwrap_err();
        assert_eq!(why.code(), Some("tool-error"));
    }

    #[test]
    fn a_paid_order_releases_nothing() {
        let mut run = TestRun::start(order(), json!({ "cents": 4000 }));
        run.tool_replies(reserve::TOOL, "held".into());
        run.tool_replies(charge::TOOL, Charge { id: "ch_1".into() });
        assert!(run.tool_calls().is_empty());
        assert_eq!(run.output(), Ok(Charge { id: "ch_1".into() }));
    }
}
