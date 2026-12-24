//! `TestRun` runs a workflow with no runtime, tool, model or clock behind it:
//! the test says what each answers, and passes the time. So the failures and
//! the waits that are hard to have in earnest are each a line. A `main` does
//! here what a `#[test]` would: those are at the end.
//! `cargo run --example test-a-workflow`, `cargo test --example test-a-workflow`

use std::time::Duration;

use corbits_core::testing::TestRun;
use corbits_core::{tool, Failure, Flow, Workflow};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Ships an order, and answers the parcel's number.
#[tool]
fn ship(order: String) -> Result<String, Failure> {
    Err(Failure::new("no-carrier", format!("{order} is an example")))
}

/// Asks the customer how it was.
#[tool]
fn ask_how_it_was(parcel: String) -> Result<(), Failure> {
    Err(Failure::new("no-mail", format!("{parcel} is an example")))
}

async fn order(flow: Flow, order: String) -> Result<String, Failure> {
    let ship = flow.call(ship { order }).retry(2, Duration::from_secs(60));
    let parcel = ship.await?;
    flow.sleep(30 * DAY).await;
    let ask = ask_how_it_was {
        parcel: parcel.clone(),
    };
    flow.call(ask).await?;
    Ok(parcel)
}

fn orders() -> Workflow {
    Workflow::new("shop/order", "1", order).tools([ship::tool(), ask_how_it_was::tool()])
}

fn main() {
    let mut run = TestRun::start(orders(), "A-1");
    println!("{}", run.called(ship::TOOL)[0].order); // A-1

    run.tool_replies(ship::TOOL, "P-7".to_owned());
    println!("{}", run.tool_calls().len()); // 0

    run.pass(30 * DAY);
    println!("{}", run.called(ask_how_it_was::TOOL)[0].parcel); // P-7

    run.tool_replies(ask_how_it_was::TOOL, ());
    println!("{:?}", run.output::<String>()); // Ok("P-7")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_answer() -> Failure {
        Failure::new("down", "the carrier does not answer")
    }

    #[test]
    fn a_carrier_that_is_down_is_asked_again_after_a_minute() {
        let mut run = TestRun::start(orders(), "A-1");
        run.tool_fails(ship::TOOL, no_answer());
        assert!(run.tool_calls().is_empty());
        run.pass(Duration::from_secs(60));
        assert_eq!(run.called(ship::TOOL)[0].order, "A-1");
    }

    #[test]
    fn an_order_no_carrier_takes_fails_and_asks_nobody_how_it_was() {
        let mut run = TestRun::start(orders(), "A-1");
        run.tool_fails(ship::TOOL, no_answer());
        run.pass(Duration::from_secs(60));
        run.tool_fails(ship::TOOL, no_answer());
        let why = run.output::<String>().unwrap_err();
        assert_eq!(why.code(), Some("down"));
    }

    #[test]
    fn nobody_is_asked_before_the_month_is_over() {
        let mut run = TestRun::start(orders(), "A-1");
        run.tool_replies(ship::TOOL, "P-7".to_owned());
        run.pass(29 * DAY);
        assert!(run.tool_calls().is_empty());
        run.pass(DAY);
        assert_eq!(run.tool_calls().len(), 1);
    }
}
