//! An order as a document kept in a file, with a module that takes the
//! payment and says when it settled. `cargo run --example document-order`
//!
//! It prints:
//!
//! ```text
//! {
//!   "reply": "Thank you: your kettle is on its way.",
//!   "told": [
//!     "told by email",
//!     null,
//!     "told by sms"
//!   ]
//! }
//! ```

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use corbits_core::document::{include_workflow_document, LoadedDocument, Registry};
use corbits_core::modules::{InputName, ModuleOf, OpName, StateName};
use corbits_core::testing::Scripted;
use corbits_core::{json, tool, Agent, Failure, LocalRuntime, Shaped, ToolAnswer};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Shaped)]
struct Order {
    id: String,
    cents: u64,
    channels: Vec<String>,
}

#[derive(Serialize, Shaped)]
struct Checked {
    id: String,
    cents: u64,
    channels: Vec<String>,
    /// A person looks at an order above $100 before it is charged.
    review: bool,
    summary: String,
}

fn validate(order: Order) -> Result<Checked, String> {
    if order.channels.is_empty() {
        return Err(format!("order {} names no channel to tell", order.id));
    }
    let (euros, cents) = (order.cents / 100, order.cents % 100);
    Ok(Checked {
        summary: format!("Order {} for ${euros}.{cents:02}", order.id),
        review: order.cents > 10_000,
        id: order.id,
        cents: order.cents,
        channels: order.channels,
    })
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charge {
    order: String,
    cents: u64,
}

#[derive(Serialize, Deserialize, Shaped)]
#[serde(rename_all = "camelCase")]
struct Charged {
    charge_id: String,
}

#[derive(Clone, Serialize, Deserialize, Shaped)]
#[serde(rename_all = "camelCase")]
struct Settled {
    charge_id: String,
    paid: bool,
}

/// Whether what came is the settlement of the charge the step waits for.
fn settles(settled: Settled, charge: String) -> bool {
    settled.charge_id == charge && settled.paid
}

const PAYMENTS: StateName<()> = StateName::new("payments");
const CHARGE: OpName<Charge, Charged> = OpName::new("payments", "charge");
const SETTLED: InputName<Settled> = InputName::new("payments", "settled");

/// Asks a person to look at the order.
#[tool]
fn ask_reviewer(input: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "order": input }))
}

/// Tells a customer by one channel.
#[tool]
fn notify(input: String) -> Result<String, Failure> {
    if input == "fax" {
        return Err(Failure::new("no-line", "no fax line"));
    }
    Ok(format!("told by {input}"))
}

fn order() -> Result<LoadedDocument, Box<dyn std::error::Error>> {
    let payments = ModuleOf::new(PAYMENTS, 1)
        .idempotent_op(CHARGE, |(), _| {})
        .input(SETTLED, |(), _| {})
        .build()?;
    let writer = Agent::new("writer")
        .system_prompt("Write the customer a one-line thank-you for the order.");
    let registry = Registry::new()
        .director(writer)
        .module(payments)
        .tools([ask_reviewer::tool(), notify::tool()])
        .function("validate", "1", validate)
        .function("settles", "1", settles);
    // Read and checked when this program is compiled.
    let order = include_workflow_document!("../documents/order.json");
    Ok(registry.load(&order)?)
}

async fn charge(charge: Charge) -> Result<Charged, Failure> {
    let charge_id = format!("ch_{}", charge.order);
    Ok(Charged { charge_id })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder()
        .inference(Scripted::new(["Thank you: your kettle is on its way."]))
        .op(CHARGE, charge)
        .build()?;

    let given = json!({ "id": "A-1", "cents": 4000, "channels": ["email", "fax", "sms"] });
    let run = runtime.start(&order()?, given).await?;
    run.settled().await?;
    let settled = Settled {
        charge_id: "ch_A-1".into(),
        paid: true,
    };
    run.send_input_as("evt_1", SETTLED, &settled).await?;
    println!("{:#}", run.output::<Value>().await?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use corbits_core::document::{
        call_op, compute, later, map, receive, run, tool, DocumentBuilder, FunctionName,
    };
    use corbits_core::testing::TestRun;
    use corbits_core::{DirectorName, GateAnswer};

    use super::*;

    #[derive(Serialize, Shaped)]
    struct Done {
        reply: String,
        told: Vec<Option<String>>,
    }

    /// The same document, made by Rust.
    #[test]
    fn a_builder_makes_the_file() {
        const VALIDATE: FunctionName<Order, Checked> = FunctionName::new("validate");
        const SETTLES: FunctionName<(Settled, String), bool> = FunctionName::new("settles");
        const WRITER: DirectorName<String> = DirectorName::new("writer");

        let mut doc = DocumentBuilder::new("order");
        let order = doc.add("validate", compute(VALIDATE));
        let reply = doc.add("draft", run(WRITER).input(&order.summary));
        let look = tool(ask_reviewer::TOOL).input(&order.summary);
        let review = doc.add("review", look.after(&reply).when(&order.review));

        let charge = later!(Charge {
            order: order.id,
            cents: order.cents,
        });
        let charge = call_op(CHARGE).input(charge).after(&reply).after(&review);
        let charged = doc.add("charge", charge);
        let paid = receive(SETTLED).accepts(SETTLES).input(&charged.charge_id);
        let paid = doc.add("paid", paid.timeout(Duration::from_secs(24 * 60 * 60)));

        let notify = map(tool(notify::TOOL)).input(&order.channels).tolerate(1);
        let told = doc.add("notify", notify.after(&paid));
        doc.output(later!(Done { reply, told }));

        let file = include_workflow_document!("../documents/order.json");
        assert_eq!(doc.build().unwrap().as_json(), file.as_json());
    }

    fn charged(charge_id: &str) -> Charged {
        let charge_id = charge_id.into();
        Charged { charge_id }
    }

    fn settled(charge_id: &str) -> Settled {
        Settled {
            charge_id: charge_id.into(),
            paid: true,
        }
    }

    fn started(cents: u64) -> TestRun {
        let given = json!({ "id": "A-1", "cents": cents, "channels": ["email", "fax"] });
        let mut run = TestRun::start(order().unwrap(), given);
        run.child_replies("draft", "Thank you.");
        run
    }

    #[test]
    fn a_large_order_is_looked_at_before_it_is_charged() {
        let mut run = started(40_000);
        run.tool_replies(ask_reviewer::TOOL, ToolAnswer::ask(json!({})));
        run.answer("review", GateAnswer::content("Fine."));
        run.op_replies(CHARGE, charged("ch"));
        run.send_input(SETTLED, &settled("ch"));
        assert_eq!(run.called(notify::TOOL)[0].input, "email");
    }

    #[test]
    fn a_settlement_that_came_before_the_charge_was_answered_counts() {
        let mut run = started(4000);
        run.send_input(SETTLED, &settled("other"));
        run.send_input(SETTLED, &settled("ch"));
        run.op_replies(CHARGE, charged("ch"));
        run.tool_replies(notify::TOOL, "told".into());
        run.tool_fails(notify::TOOL, Failure::new("no-line", "no fax line"));
        let output: Value = run.output().unwrap();
        assert_eq!(
            output,
            json!({ "reply": "Thank you.", "told": ["told", null] })
        );
    }
}
