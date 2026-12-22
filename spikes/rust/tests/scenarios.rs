//! Every executor scenario of `conformance/scenarios/`, run on this crate's
//! executor.

mod support;

use support::scenario::{run, scenarios};

#[tokio::test(start_paused = true)]
async fn the_executor_keeps_every_scenario() {
    let mut strayed = Vec::new();
    let scenarios = scenarios();
    assert!(!scenarios.is_empty());
    for (name, scenario) in scenarios {
        if let Err(problems) = run(&scenario).await {
            strayed.push(format!("{name}: {problems}"));
        }
    }
    assert!(strayed.is_empty(), "{}", strayed.join("\n"));
}
