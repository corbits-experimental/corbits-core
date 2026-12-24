//! An editor is asked, and a day's wait is the deadline: the first of the
//! two decides. `cargo run --example document-deadline` answers in time, and
//! `cargo test --example document-deadline` passes the day.

use corbits_core::document::{include_workflow_document, LoadedDocument, Registry};
use corbits_core::{json, tool, GateAnswer, LocalRuntime, ToolAnswer};

/// Asks the editor, who answers when they have the time.
#[tool]
fn ask_editor(input: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "draft": input }))
}

/// Publishes a line.
#[tool]
fn publish(input: String) -> String {
    format!("published: {input}")
}

fn launch() -> LoadedDocument {
    let launch = include_workflow_document!("../documents/deadline.json");
    Registry::new()
        .tools([ask_editor::tool(), publish::tool()])
        .load(&launch)
        .expect("every tool is held")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime
        .start(&launch(), "Boil water with sunshine.")
        .await?;
    let gate = run.gate("answer-approved").await?;
    run.answer(&gate, GateAnswer::content("Ship it.")).await?;
    println!("{}", run.output::<String>().await?); // approved
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use corbits_core::document::{race, send, tool, wait, DocumentBuilder, Later};
    use corbits_core::state::StepPhase;
    use corbits_core::testing::TestRun;

    use super::*;

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    /// The same document, made by Rust.
    #[test]
    fn a_builder_makes_the_file() {
        let mut doc = DocumentBuilder::new("launch");
        let line: Later<String> = doc.input();
        let answer = race()
            .racer("approved", tool(ask_editor::TOOL))
            .racer("expired", wait(DAY));
        let answer = doc.add("answer", answer);

        let publish = tool(publish::TOOL).input(&line);
        doc.add("publish", publish.when(answer.winner.equals("approved")));
        let nudge = send("editor@example.com").subject("Still waiting");
        let nudge = nudge.input(&line).when(answer.winner.equals("expired"));
        doc.add("nudge", nudge);
        doc.output(&answer.winner);

        let file = include_workflow_document!("../documents/deadline.json");
        assert_eq!(doc.build().unwrap().as_json(), file.as_json());
    }

    fn asked() -> TestRun {
        let mut run = TestRun::start(launch(), "Boil water with sunshine.");
        run.tool_replies(ask_editor::TOOL, ToolAnswer::ask(json!({})));
        run
    }

    #[test]
    fn an_answer_in_time_publishes() {
        let mut run = asked();
        run.answer("answer-approved", GateAnswer::content("Ship it."));
        run.tool_replies(publish::TOOL, "published".into());
        assert_eq!(run.output(), Ok("approved".to_owned()));
    }

    #[test]
    fn a_day_without_one_sends_a_nudge() {
        let mut run = asked();
        run.pass(DAY);
        run.message_sent();
        assert_eq!(run.state().steps["publish"].phase, StepPhase::Skipped);
        assert!(run.state().gates.is_empty());
        assert_eq!(run.output(), Ok("expired".to_owned()));
    }
}
