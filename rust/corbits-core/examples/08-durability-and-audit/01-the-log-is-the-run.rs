//! A run is its log. Each input, each turn and each call is an event, appended
//! in order: a call as an intent before it is made, and as an outcome after.
//! The state is stored nowhere: `fold` computes it from the events, so whoever
//! holds the log gets the same one. `cargo run --example the-log-is-the-run`

use corbits_core::state::fold;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{tool, Agent, LocalRuntime};

/// The time now.
#[tool]
fn clock() -> String {
    "noon".into()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("timekeeper")
        .system_prompt("Tell the time.")
        .tool(clock::tool());
    let model = Scripted::new([call_tool("clock", ()), say("It is noon.")]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let run = runtime.start(&agent, "What time is it?").await?;
    run.ended().await?;

    let events = run.events().await?;
    let kinds: Vec<_> = events.iter().map(|event| event.kind()).collect();
    println!("{}", kinds.join("\n"));
    // run.started
    // director.resolved
    // turn.appended
    // intent.inference.complete
    // outcome.inference.complete
    // turn.appended
    // usage.recorded
    // intent.access.decide
    // outcome.access.decide
    // intent.tools.run
    // outcome.tools.run
    // turn.appended
    // intent.inference.complete
    // outcome.inference.complete
    // turn.appended
    // usage.recorded
    // run.completed

    let folded = fold(&events, None);
    println!("{}", folded == run.state().await?); // true

    // The first events of a log fold too. After the fourth, the model was
    // asked and has not answered yet.
    let asked = fold(&events[..4], None);
    let out = asked.in_flight.len();
    println!("{:?}, {out} call out", asked.status.status); // Running, 1 call out
    Ok(())
}
