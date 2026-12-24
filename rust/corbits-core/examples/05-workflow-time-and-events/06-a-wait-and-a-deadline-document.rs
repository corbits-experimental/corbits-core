//! The launch of `06-a-wait-and-a-deadline` as a document: `wait_until` reads
//! its time from the input, and `timeout` is the same word.
//! `cargo run --example a-wait-and-a-deadline-document`

use std::time::Duration;

use corbits_core::document::{call, wait_until, DocumentBuilder, Later, Registry};
use corbits_core::testing::tokio_clock;
use corbits_core::{tool, LocalRuntime, Shaped, ToolAnswer};
use serde::Serialize;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Serialize, Shaped)]
struct Draft {
    line: String,
    ask_at: String,
}

/// Asks the editor whether to publish a line.
#[tool]
fn ask_editor(line: String) -> ToolAnswer {
    ToolAnswer::ask(line)
}

#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("launch");
    let draft: Later<Draft> = doc.input();
    let time = doc.add("time", wait_until(&draft.ask_at));
    let asked = call!(ask_editor { line: draft.line }).after(&time);
    let line = doc.add("editor", asked.timeout(DAY));
    doc.output(&line);

    let launch = Registry::new()
        .tool(ask_editor::tool())
        .load(&doc.build()?)?;
    let runtime = LocalRuntime::builder()
        .clock(tokio_clock("2026-03-02T09:00:00Z"))
        .build()?;

    let draft = Draft {
        line: "Boil water with sunshine.".into(),
        ask_at: "2026-03-02T10:00:00Z".into(),
    };
    let run = runtime.start(&launch, draft).await?;
    let gate = run.gate("editor").await?;
    println!("asked at {}", gate.gate.opened_at); // asked at 2026-03-02T10:00:00.000Z

    // Nobody answers, and the deadline fails the run.
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: timeout: step editor: did not finish within its timeoutMs (86400000)
    if let Some(at) = &run.state().await?.status.ended_at {
        println!("ended at {at}"); // ended at 2026-03-03T10:00:00.000Z
    }
    println!("{} gates are open", run.report().await?.gates.len()); // 0 gates are open
    Ok(())
}
