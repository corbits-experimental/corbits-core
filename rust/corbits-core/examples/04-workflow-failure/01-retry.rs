//! `retry` tries a step again after a wait, twice as long each time and never
//! more than `longest`. `unless` names the codes that no other try would mend,
//! and `only` those that alone are worth one. What still fails is an `Err` like
//! any other: `?` hands it on, and a `match` goes on without the step, here
//! with yesterday's rate. `cargo run --example retry`

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

static ASKED: AtomicU32 = AtomicU32::new(0);

/// Asks the exchange for a rate.
#[tool]
fn live_rate(pair: String) -> Result<String, Failure> {
    ASKED.fetch_add(1, Ordering::Relaxed);
    if pair.len() != 7 {
        return Err(Failure::new("no-such-pair", format!("{pair} is no pair")));
    }
    Err(Failure::new("down", "the exchange does not answer"))
}

/// The rate as it was at the end of yesterday.
#[tool]
fn cached_rate(pair: String) -> String {
    format!("1.08 {pair}, yesterday")
}

async fn rate(flow: Flow, pair: String) -> Result<String, Failure> {
    let live = flow
        .call(live_rate { pair: pair.clone() })
        .retry(4, Duration::from_millis(10))
        .longest(Duration::from_millis(20))
        .unless(["no-such-pair"]);
    match live.await {
        Err(why) if why.code() == Some("down") => flow.call(cached_rate { pair }).await,
        live => live,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let rate = Workflow::new("rate", "1", rate).tools([live_rate::tool(), cached_rate::tool()]);
    let runtime = LocalRuntime::builder().build()?;

    let run = runtime.start(&rate, "EUR/USD").await?;
    println!("{}", run.output::<String>().await?); // 1.08 EUR/USD, yesterday
    println!("{}", ASKED.swap(0, Ordering::Relaxed)); // 4

    let run = runtime.start(&rate, "EUR").await?;
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: no-such-pair: EUR is no pair
    println!("{}", ASKED.load(Ordering::Relaxed)); // 1
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    #[test]
    fn the_waits_double_up_to_the_longest() {
        let rate = Workflow::new("rate", "1", rate).tools([live_rate::tool(), cached_rate::tool()]);
        let mut run = TestRun::start(rate, "EUR/USD");
        for wait in [10, 20, 20] {
            run.tool_fails(live_rate::TOOL, Failure::new("down", ""));
            run.pass(Duration::from_millis(wait - 1));
            assert!(run.tool_calls().is_empty());
            run.pass(Duration::from_millis(1));
        }
        run.tool_replies(live_rate::TOOL, "1.09".to_owned());
        assert_eq!(run.output(), Ok("1.09".to_owned()));
    }
}
