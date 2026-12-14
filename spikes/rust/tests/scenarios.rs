//! Every executor scenario of `conformance/scenarios/`, run
//! on this crate's executor.

mod support;

use support::scenario::{run, scenarios};

#[tokio::test]
async fn the_executor_keeps_every_scenario() {
    let mut strayed = Vec::new();
    for (name, scenario) in scenarios() {
        let ran = match &scenario {
            Ok(scenario) => run(scenario).await.map(drop),
            Err(problem) => Err(format!("not read: {problem}")),
        };
        if let Err(problems) = ran {
            let section = scenario
                .map(|s| format!(" ({})", s.section))
                .unwrap_or_default();
            strayed.push(format!("{name}{section}: {problems}"));
        }
    }
    assert!(strayed.is_empty(), "{}", strayed.join("\n"));
}
