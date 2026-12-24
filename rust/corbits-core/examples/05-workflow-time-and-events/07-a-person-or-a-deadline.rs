//! `race` waits for the first of two, and lets the other go: here an editor's
//! answer, or a day. A deadline that is no failure but another way on is
//! written so; one that should fail the step is its `timeout`, as in
//! `06-a-wait-and-a-deadline`. `cargo run --example a-person-or-a-deadline`
//!
//! It prints:
//!
//! ```text
//! published: Boil water with sunshine.
//! approved
//! editor@example.com: still waiting for "Boil water with sunshine."
//! expired, with 0 gates open
//! ```

use std::time::Duration;

use corbits_core::testing::tokio_clock;
use corbits_core::workflow::{race, Either};
use corbits_core::{tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Workflow};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Publishes a line.
#[tool]
fn publish(line: String) {
    println!("published: {line}");
}

/// Tells someone that a line still waits for them.
#[tool]
fn nudge(to: String, line: String) {
    println!("{to}: still waiting for {line:?}");
}

async fn launch(flow: Flow, line: String) -> Result<String, Failure> {
    let editor = Gate::approval("editor").request(line.clone());
    match race(flow.ask(editor).approved(), flow.sleep(DAY)).await {
        Either::Left(approved) => {
            approved?;
            flow.call(publish { line }).await?;
            Ok("approved".into())
        }
        Either::Right(()) => {
            let to = "editor@example.com".into();
            flow.call(nudge { to, line }).await?;
            Ok("expired".into())
        }
    }
}

#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let launch = Workflow::new("launch", "1", launch).tools([publish::tool(), nudge::tool()]);
    // The clock is tokio's, stopped: a day in which nobody answers passes at
    // once.
    let runtime = LocalRuntime::builder()
        .clock(tokio_clock("2026-03-02T09:00:00Z"))
        .build()?;

    let run = runtime.start(&launch, "Boil water with sunshine.").await?;
    let gate = run.gate("editor").await?;
    run.answer(&gate, GateAnswer::approved()).await?;
    println!("{}", run.output::<String>().await?);

    let run = runtime.start(&launch, "Boil water with sunshine.").await?;
    let outcome: String = run.output().await?;
    let open = run.report().await?.gates.len();
    println!("{outcome}, with {open} gates open");
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    fn asked() -> TestRun {
        let launch = Workflow::new("launch", "1", launch);
        TestRun::start(launch.tools([publish::tool(), nudge::tool()]), "A line.")
    }

    #[test]
    fn an_answer_in_time_publishes() {
        let mut run = asked();
        run.answer("editor", GateAnswer::approved());
        run.tool_replies(publish::TOOL, ());
        assert_eq!(run.output(), Ok("approved".to_owned()));
    }

    #[test]
    fn a_day_without_one_closes_the_gate_and_nudges() {
        let mut run = asked();
        run.pass(DAY);
        assert!(run.state().gates.is_empty());
        assert_eq!(run.called(nudge::TOOL)[0].line, "A line.");
    }
}
