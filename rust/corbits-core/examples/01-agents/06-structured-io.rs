//! An input that is no text reaches the model as its JSON, in one user turn:
//! any type that is `Serialize` will do. What an agent completes with is the
//! text of its reply. So to have a struct back, the system prompt asks for
//! JSON, which the run's output is read from.
//! `cargo run --example structured-io`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
struct Trip {
    city: String,
    days: u32,
    rain: bool,
}

#[derive(Debug, Deserialize)]
struct PackingList {
    items: Vec<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("packer").system_prompt(
        r#"Reply with JSON only: { "items": string[] } for the trip you are given."#,
    );

    let model = Scripted::new([r#"{ "items": ["umbrella", "2 shirts"] }"#]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let trip = Trip {
        city: "Lisbon".into(),
        days: 2,
        rain: true,
    };
    let run = runtime.start(&agent, trip).await?;
    let list: PackingList = run.output().await?;
    println!("{:?}", list.items); // ["umbrella", "2 shirts"]

    let asked = &run.state().await?.conversation[0].turn;
    println!("{}", asked.text()); // {"city":"Lisbon","days":2,"rain":true}
    Ok(())
}
