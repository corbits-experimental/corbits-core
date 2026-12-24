//! `#[tool]` makes a tool of a function: its name, its doc comment as the
//! description the model chooses it by, and the shape of its arguments. The
//! agent offers the tool to the model and carries the function too, so the run
//! needs nothing else. In the script, `call_tool` is a reply that calls the
//! tool. The model then sees what the function answered, and answers from it.
//! `cargo run --example a-tool`

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, LocalRuntime};

/// Today's weather in a city.
#[tool]
fn weather(
    /// The city, in English.
    city: String,
) -> String {
    format!("Rain in {city}.")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("forecaster")
        .system_prompt("Answer questions about the weather with the weather tool.")
        .tool(weather::tool());

    let model = Scripted::new([
        call_tool("weather", json!({ "city": "Lisbon" })),
        say("Yes: rain."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let question = "Do I need an umbrella in Lisbon?";
    let run = runtime.start(&agent, question).await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    println!("{}", tool_results(&state)[0].text); // Rain in Lisbon.
    println!("{}", report.reply.unwrap_or_default()); // Yes: rain.
    Ok(())
}
