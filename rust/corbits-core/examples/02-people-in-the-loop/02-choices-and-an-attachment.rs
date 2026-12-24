//! The tool decides what the person sees: a gate's request is whatever it
//! asks with. Here that is the choices, and the kind of file the person may
//! attach. The answer can be more than text too, here a text block and an
//! image block. The image's bytes go into the run's blobs and the log only
//! names them. The call's result keeps both blocks, so the model sees the
//! image itself and not a description of it.
//! `cargo run --example choices-and-an-attachment`

use corbits_core::event::shapes::ResultBlock;
use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, GateAnswer, LocalRuntime, ToolAnswer};

/// Asks the user to pick one option; they may attach a file.
#[tool]
fn choose(options: Vec<String>) -> ToolAnswer {
    ToolAnswer::ask(json!({ "choices": options, "attach": "image/png" }))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("designer")
        .system_prompt("Pick a logo color with the user, then describe the logo.")
        .tool(choose::tool());

    let model = Scripted::new([
        call_tool("choose", json!({ "options": ["red", "blue"] })),
        say("A blue circle, as in your sketch."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "Make me a logo.").await?;
    let gate = run.gate("choose").await?;
    println!("{}", json!(gate.request)); // {"choices":["red","blue"],"attach":"image/png"}

    let sketch = b"\x89PNG\r\n\x1a\n, and the rest of the file";
    let sketch = run.attach(sketch, "image/png").await?;
    let answer = vec![ResultBlock::text("blue"), ResultBlock::image(sketch)];
    run.answer(&gate, GateAnswer::content(answer)).await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    for block in tool_results(&state)[0].content {
        println!("{}", json!(block)["type"]);
    }
    // "text"
    // "image"
    println!("{}", report.reply.unwrap_or_default()); // A blue circle, as in your sketch.
    Ok(())
}
