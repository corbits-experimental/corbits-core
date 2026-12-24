//! The log is the audit trail. A person's answer is an event, and its
//! `principal` says who gave it. Each reply of a model leaves what it cost,
//! under the source that gave it. An auditor reads both from the events alone.
//! `cargo run --example who-answered-and-what-it-cost`

use corbits_core::readers::{answers, total_usage};
use corbits_core::state::fold;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{tool, Agent, GateAnswer, LocalRuntime, Principal, ToolAnswer};

/// Asks the finance team for a budget.
#[tool]
fn ask_budget() -> ToolAnswer {
    ToolAnswer::ask("What is the offsite budget?")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("planner")
        .system_prompt("Plan the offsite. Ask finance for the budget.")
        .model("small")
        .tool(ask_budget::tool());
    let model = Scripted::new([
        call_tool("ask_budget", ()).costing(200, 30),
        say("Book the lake house.").costing(200, 30),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let run = runtime.start(&agent, "Plan our offsite.").await?;
    let gate = run.gate("ask_budget").await?;
    let budget = GateAnswer::content("5000 EUR").by(Principal::new("pat")?);
    run.answer(&gate, budget).await?;
    run.ended().await?;

    let events = run.events().await?;
    let answers = answers(&events);
    let answer = &answers[0].answer;
    let said: String = answer.read()?;
    println!("{:?} said {said}", answer.principal); // Some("pat") said 5000 EUR

    let state = fold(&events, None);
    let source = &state.usage.by_source[0];
    println!("{} {:?}", source.source_id, source.model); // default Some("small")
    let spent = total_usage(&state);
    println!("{} in, {} out", spent.input.get(), spent.output.get()); // 400 in, 60 out
    Ok(())
}
