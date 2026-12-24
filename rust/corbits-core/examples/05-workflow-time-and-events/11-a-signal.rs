//! A signal is a value sent to a run by name, by any program that knows the
//! run's id: here the courier's, first when it has the parcel and again when
//! somebody signed for it. The workflow takes each by `flow.signal`, as the type
//! its `SignalName` says. One that comes before the workflow waits for it is
//! kept until it does. `cargo run --example a-signal`

use std::time::Duration;

use corbits_core::{Failure, Flow, LocalRuntime, SignalName, Workflow};
use serde::{Deserialize, Serialize};

const WEEK: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[derive(Serialize, Deserialize)]
struct Parcel {
    number: String,
    grams: u32,
}

/// The courier has it.
const COLLECTED: SignalName<Parcel> = SignalName::new("collected");
/// Who signed for it.
const DELIVERED: SignalName<String> = SignalName::new("delivered");

async fn delivery(flow: Flow, order: String) -> Result<String, Failure> {
    let Parcel { number, grams } = flow.signal(COLLECTED).await?;
    let name = flow.signal(DELIVERED).timeout(WEEK).await?;
    Ok(format!(
        "{order}: {number}, {grams} g, signed for by {name}"
    ))
}

fn deliveries() -> Workflow {
    Workflow::new("shop/delivery", "1", delivery)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&deliveries(), "order 7").await?;

    // The second may well be there before the first was taken.
    let number = "P-1".into();
    run.signal(COLLECTED, Parcel { number, grams: 900 }).await?;
    run.signal(DELIVERED, "Ada").await?;
    println!("{}", run.output::<String>().await?); // order 7: P-1, 900 g, signed for by Ada
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    #[test]
    fn a_parcel_nobody_signs_for_in_a_week_fails_the_run() {
        let mut run = TestRun::start(deliveries(), "order 7");
        let number = "P-1".into();
        run.signal(COLLECTED, Parcel { number, grams: 900 });
        run.pass(WEEK);
        let why = run.output::<String>().unwrap_err();
        assert_eq!(why.code(), Some("timeout"));
    }
}
