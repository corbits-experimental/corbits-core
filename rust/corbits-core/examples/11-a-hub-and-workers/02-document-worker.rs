//! A worker whose users store workflows while it works: each line of stdin is
//! one that was saved just now, as JSON, or `forget <id> <hash>` once no run
//! is under that version any more. Runs of them are started at the hub.
//!
//! ```text
//! HUB_TOKEN=<executor token> cargo run --example document-worker <hub-url>
//! ```

use corbits_core::document::Registry;
use corbits_core::ports::http::HttpPorts;
use corbits_core::testing::{say, ScriptedBy};
use corbits_core::{json, tool, Agent, Director, Serving, ToolAnswer, Worker, WorkflowDocument};
use serde_json::Value;

/// Looks a customer up.
#[tool]
fn find_customer(email: String) -> String {
    format!("customer {email}")
}

/// Asks a colleague, who answers when they have the time.
#[tool]
fn ask_colleague(input: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "about": input }))
}

/// What the users' workflows may name.
fn registry() -> Registry {
    Registry::new()
        .tools([find_customer::tool(), ask_colleague::tool()])
        .function("shout", "1", |text: String| text.to_uppercase())
        .director(Agent::new("greeter").system_prompt("Greet whom you are told of."))
}

/// Serves a workflow from now on, and answers with the hash its runs will be
/// under: keep it beside the version.
fn save(serving: &Serving, text: &str) -> Result<Value, Box<dyn std::error::Error>> {
    let document: WorkflowDocument = text.parse()?;
    let loaded = registry().load(&document)?;
    let saved = json!({ "saved": document.id(), "hash": loaded.hash() });
    serving.director(loaded)?;
    Ok(saved)
}

fn told(serving: &Serving, line: &str) -> Value {
    if let Some(("forget", version)) = line.split_once(' ') {
        let (id, hash) = version.split_once(' ').unwrap_or_default();
        return json!({ "forgot": serving.forget(id, hash) });
    }
    save(serving, line).unwrap_or_else(|why| json!({ "refused": why.to_string() }))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::args().nth(1).ok_or("give the hub's url")?;
    let token = std::env::var("HUB_TOKEN").map_err(|_| "set HUB_TOKEN to an executor's token")?;

    // No workflow is stored yet. One that starts with some gives the last
    // version of each to `director`, and the earlier ones to `previous`.
    let worker = Worker::builder(HttpPorts::builder(url, token).build()?)
        .learns()
        .inference(ScriptedBy::new(|_, about| say(format!("Hello, {about}!"))))
        .build()?;

    let serving = worker.serving();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            println!("{}", told(&serving, &line));
        }
    });
    worker.run_until(tokio::signal::ctrl_c()).await?;
    Ok(())
}
