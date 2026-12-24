//! Some tools need a person to answer them. A tool that answers
//! `ToolAnswer::ask` does not answer the model yet: the agent opens a gate, a
//! point where the run waits for someone outside it, and the gate carries
//! what was asked. `answer` closes it, what the person said becomes the
//! tool's result, and the model reads that next. `by` records who answered.
//! `cargo run --example ask-a-person`

use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, GateAnswer, LocalRuntime, Principal, ToolAnswer};

/// Asks the user a question and waits for the answer.
#[tool]
fn ask_user(question: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "question": question }))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("planner")
        .system_prompt("Plan the team lunch. Ask the user what you do not know.")
        .tool(ask_user::tool());

    let model = Scripted::new([
        call_tool("ask_user", json!({ "question": "How many people?" })),
        say("Booked a table for 6."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "Book lunch on Friday.").await?;
    let report = run.settled().await?;
    println!("{:?}", report.waiting_on); // Some(Answer)

    let gate = run.gate("ask_user").await?;
    println!("{}", json!(gate.request)); // {"question":"How many people?"}

    let pat = Principal::new("pat")?;
    run.answer(&gate, GateAnswer::content("6").by(pat)).await?;
    let report = run.ended().await?;
    println!("{}", report.reply.unwrap_or_default()); // Booked a table for 6.
    Ok(())
}
