//! An order from start to end, each kind of step in its place: a model drafts
//! the reply, a person looks at a large order, a module charges the card, the
//! run waits a day at most for word that it was paid, and each channel the
//! customer named is told, though one may fail. What only decides is a plain
//! function; what acts on the world is a tool or an op. `05-document-order` is
//! the same order as a document. `cargo run --example an-order`

use std::sync::Arc;
use std::time::Duration;

use corbits_core::modules::{InputName, InvalidModule, Module, ModuleOf, OpName, StateName};
use corbits_core::testing::Scripted;
use corbits_core::workflow::at_most;
use corbits_core::{json, tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Shaped, Workflow};
use serde::{Deserialize, Serialize};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const THANK: &str = "Write the customer a one-line thank-you for the order.";
const REVIEWER: &str = "reviewer";

#[derive(Serialize, Deserialize)]
struct Order {
    id: String,
    cents: u32,
    channels: Vec<String>,
}

impl Order {
    fn check(&self) -> Result<(), Failure> {
        let why = match self {
            Order { cents: 0, .. } => "is for nothing",
            Order { channels, .. } if channels.is_empty() => "names no channel to tell",
            _ => return Ok(()),
        };
        let why = format!("order {} {why}", self.id);
        Err(Failure::new("bad-order", why))
    }

    /// Whether a person looks at it before it is charged.
    fn is_large(&self) -> bool {
        self.cents > 10_000
    }

    fn summary(&self) -> String {
        let (dollars, cents) = (self.cents / 100, self.cents % 100);
        format!("Order {} for ${dollars}.{cents:02}", self.id)
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Done {
    reply: String,
    told: Vec<Option<String>>,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charge {
    order: String,
    cents: u32,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Charged {
    charge: String,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Settled {
    charge: String,
    paid: bool,
}

const PAYMENTS: StateName<()> = StateName::new("payments");
const CHARGE: OpName<Charge, Charged> = OpName::new("payments", "charge");
const SETTLED: InputName<Settled> = InputName::new("payments", "settled");

fn payments() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(PAYMENTS, 1)
        .idempotent_op(CHARGE, |(), _| {})
        .input(SETTLED, |(), _| {})
        .build()
}

/// Tells a customer by one channel.
#[tool]
fn notify(channel: String) -> Result<String, String> {
    if channel == "fax" {
        return Err("no fax line".into());
    }
    Ok(format!("told by {channel}"))
}

async fn order(flow: Flow, order: Order) -> Result<Done, Failure> {
    order.check()?;
    let reply = flow.prompt(THANK, order.summary()).await?;
    if order.is_large() {
        let look = Gate::approval(REVIEWER).request(order.summary());
        flow.ask(look).approved().await?;
    }

    let charge = Charge {
        order: order.id,
        cents: order.cents,
    };
    // Not taken back when what follows fails: a charge that is, by an `undo`, is
    // in `03-order-saga`.
    let charged = flow.call_op(CHARGE, &charge).await?;
    flow.within(DAY, paid(&flow, &charged)).await??;

    let channels = order.channels.into_iter();
    let notices = channels.map(|channel| flow.call(notify { channel }));
    let told = at_most(4, notices).await;
    if told.iter().filter(|told| told.is_err()).count() > 1 {
        return Err(Failure::new("not-told", "more than one channel failed"));
    }
    let told = told.into_iter().map(Result::ok).collect();
    Ok(Done { reply, told })
}

/// Waits for word that this charge was paid, and passes that of others by.
async fn paid(flow: &Flow, charged: &Charged) -> Result<(), Failure> {
    loop {
        let settled = flow.receive(SETTLED).await?;
        if settled.charge == charged.charge && settled.paid {
            return Ok(());
        }
    }
}

fn orders() -> Result<Workflow, InvalidModule> {
    let orders = Workflow::new("order", "1", order).tool(notify::tool());
    Ok(orders.module(payments()?))
}

async fn charge(charge: Charge) -> Result<Charged, Failure> {
    let charge = format!("ch_{}", charge.order);
    Ok(Charged { charge })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new(["Your kettle is on its way.", "Thanks for the order!"]);
    let runtime = LocalRuntime::builder()
        .inference(model)
        .op(CHARGE, charge)
        .build()?;
    let orders = orders()?;
    let order = |id: &str, cents, channels: &[&str]| Order {
        id: id.into(),
        cents,
        channels: channels.iter().map(ToString::to_string).collect(),
    };
    let paid = |charge: &str| Settled {
        charge: charge.into(),
        paid: true,
    };

    // $40 needs no one to look at it.
    let small = order("A-1", 4000, &["email", "fax", "sms"]);
    let run = runtime.start(&orders, small).await?;
    run.send_input(SETTLED, &paid("ch_A-1")).await?;
    let done: Done = run.output().await?;
    println!("{} {:?}", done.reply, done.told);
    // Your kettle is on its way. [Some("told by email"), None, Some("told by sms")]

    // $400 does, before it is charged.
    let run = runtime
        .start(&orders, order("A-2", 40_000, &["email"]))
        .await?;
    let gate = run.gate(REVIEWER).await?;
    println!("{}", json!(gate.request)); // "Order A-2 for $400.00"
    run.answer(&gate, GateAnswer::approved()).await?;
    run.send_input(SETTLED, &paid("ch_A-2")).await?;
    let done: Done = run.output().await?;
    println!("{} {:?}", done.reply, done.told); // Thanks for the order! [Some("told by email")]

    let run = runtime.start(&orders, order("A-3", 0, &["email"])).await?;
    println!("{}", run.output::<Done>().await.unwrap_err());
    // the run failed: bad-order: order A-3 is for nothing
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    fn started(cents: u32) -> TestRun {
        let order = Order {
            id: "A-1".into(),
            cents,
            channels: vec!["email".into()],
        };
        let mut run = TestRun::start(orders().unwrap(), order);
        run.model_replies("Thanks.");
        run
    }

    fn charged(run: &mut TestRun) {
        let charge = "ch_1".into();
        run.op_replies(CHARGE, Charged { charge });
    }

    fn settled(charge: &str) -> Settled {
        let charge = charge.into();
        Settled { charge, paid: true }
    }

    #[test]
    fn a_large_order_that_is_refused_is_not_charged() {
        let mut run = started(40_000);
        assert!(run.asked().is_empty());
        run.answer(REVIEWER, GateAnswer::denied("who is this?"));
        let why = run.output::<Done>().unwrap_err();
        assert_eq!(why.message, "who is this?");
    }

    #[test]
    fn the_receipt_of_another_charge_passes_by() {
        let mut run = started(4000);
        charged(&mut run);
        run.send_input(SETTLED, &settled("ch_2"));
        assert!(run.tool_calls().is_empty());
        run.send_input(SETTLED, &settled("ch_1"));
        run.tool_replies(notify::TOOL, "told".into());
        assert_eq!(run.output::<Done>().unwrap().told, [Some("told".into())]);
    }

    #[test]
    fn a_charge_not_paid_within_a_day_fails_the_order() {
        let mut run = started(4000);
        charged(&mut run);
        run.pass(DAY);
        let why = run.output::<Done>().unwrap_err();
        assert_eq!(why.code(), Some("timeout"));
    }
}
