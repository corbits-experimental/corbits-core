//! Time in a workflow. `sleep_until` waits for a time, however far off, and
//! `timeout` gives a step a deadline: past it the gate is closed and the step
//! fails as `timeout`. The clock here is tokio's, stopped, so a day passes at
//! once. To go on past a deadline and not fail, race it: see
//! `07-a-person-or-a-deadline`. `cargo run --example a-wait-and-a-deadline`

use std::time::Duration;

use corbits_core::event::IsoTime;
use corbits_core::testing::tokio_clock;
use corbits_core::{json, Failure, Flow, Gate, LocalRuntime, Workflow};
use serde::Deserialize;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Deserialize)]
struct Draft {
    line: String,
    ask_at: IsoTime,
}

async fn launch(flow: Flow, draft: Draft) -> Result<String, Failure> {
    flow.sleep_until(draft.ask_at).await;
    let editor = Gate::answer("editor").request(draft.line);
    flow.ask(editor).timeout(DAY).read().await
}

#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let launch = Workflow::new("launch", "1", launch);
    let runtime = LocalRuntime::builder()
        .clock(tokio_clock("2026-03-02T09:00:00Z"))
        .build()?;

    let draft = json!({ "line": "Boil water with sunshine.", "ask_at": "2026-03-02T10:00:00Z" });
    let run = runtime.start(&launch, draft).await?;
    let gate = run.gate("editor").await?;
    println!("asked at {}", gate.gate.opened_at); // asked at 2026-03-02T10:00:00.000Z

    // Nobody answers, and the deadline fails the run.
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: timeout: editor took too long
    if let Some(at) = &run.state().await?.status.ended_at {
        println!("ended at {at}"); // ended at 2026-03-03T10:00:00.000Z
    }
    println!("{} gates are open", run.report().await?.gates.len()); // 0 gates are open
    Ok(())
}
