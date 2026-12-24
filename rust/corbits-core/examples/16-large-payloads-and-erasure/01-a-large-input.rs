//! A payload too large for an event leaves the log for a blob store. The
//! model is shown all of a document of half a megabyte, and the log keeps only
//! its name. What is over 16 KiB leaves by itself, and what is smaller stays in
//! its event. A value in its event cannot be erased, so the run as a whole is
//! not. Its values in blobs are, by name. `cargo run --example a-large-input`

use corbits_core::event::decision::ValueRef;
use corbits_core::event::Event;
use corbits_core::json::jcs_bytes;
use corbits_core::ports::ReadRequest;
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, LocalRuntime, Removal, Stores};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let document = "All work and no play makes a dull log. ".repeat(13_000);
    let stores = Stores::in_memory();
    let runtime = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new(["One line, over and over."]))
        .build()?;
    let reader = Agent::new("reader").system_prompt("Summarize.");
    let run = runtime.start(&reader, &document).await?;
    println!("{:?}", run.ended().await?.status); // Completed

    // As the store has them the events are small, and name the document.
    let read = ReadRequest::new(run.id().clone());
    let small = stores.log.read(read.clone()).await?;
    let largest = small.iter().map(|event| jcs_bytes(&json!(event))).max();
    println!("{} {}", document.len(), largest < Some(16_384)); // 507000 true
    let values: Vec<ValueRef> = small.iter().flat_map(Event::spilled).collect();
    println!("{}", json!(values));
    // [{"seq":1,"path":"/trigger/payload"},{"seq":3,"path":"/turn/content"}]

    // Read whole, they hold it again.
    let whole = json!(run.events().await?).to_string();
    println!("{}", whole.contains(&document)); // true

    // The short reply stayed in its event, so the run is not erased whole.
    if let Err(why) = run.remove(&Removal::values()).await {
        println!("{}", why.code().unwrap_or_default()); // values-inline
    }

    // The document is, and the log gains the record of it.
    run.remove(&Removal::named(values)).await?;
    let whole = json!(run.events().await?).to_string();
    println!("{}", whole.contains(&document)); // false
    let after = stores.log.read(read).await?;
    println!("{}", after.last().ok_or("it has events")?.kind()); // values.erased
    Ok(())
}
