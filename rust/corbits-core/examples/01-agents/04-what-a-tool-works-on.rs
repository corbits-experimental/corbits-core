//! A tool often works on something no model could send: a database's pool, a
//! client, a table. Mark that argument `#[with]`. The model is not offered it,
//! and the tool is given it once, as it is made: `price::tool(menu)`. Each
//! call has a clone, so hand it an `Arc`.
//! `cargo run --example what-a-tool-works-on`

use std::collections::BTreeMap;
use std::sync::Arc;

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, LocalRuntime};

type Menu = BTreeMap<&'static str, u32>;

/// What a dish costs, in euros.
#[tool]
fn price(#[with] menu: Arc<Menu>, dish: String) -> Result<u32, String> {
    let euros = menu.get(&*dish).copied();
    euros.ok_or(format!("{dish} is not on the menu"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let menu = Arc::new(Menu::from([("caldo verde", 4), ("bacalhau", 14)]));
    let price = price::tool(menu);
    println!("{}", price.definition().input_schema["required"]); // ["dish"]

    let agent = Agent::new("waiter")
        .system_prompt("Answer from the menu.")
        .tool(price);
    let model = Scripted::new([
        call_tool("price", json!({ "dish": "bacalhau" })),
        say("14 euros."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "How much is the cod?").await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    println!("{}", tool_results(&state)[0].text); // 14
    println!("{}", report.reply.unwrap_or_default()); // 14 euros.
    Ok(())
}
