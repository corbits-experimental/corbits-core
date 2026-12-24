//! To erase a run's content keeps its evidence. At `spill_over(0)` every value
//! goes to the blob store, and an event names each by a salted hash. The chain
//! covers the event as stored, so it covers the hash and not the value. An
//! erasure appends a record, `values.erased`, and deletes the blobs. Every
//! event before it is unchanged, the log still verifies, and a reader finds
//! each erased value told as absent. `cargo run --example erase-a-signed-log`

use corbits_core::crypto::SigningKey;
use corbits_core::event::Event;
use corbits_core::integrity::{verify_log, LogVerdict};
use corbits_core::integrity_sha256::Sha256Scheme;
use corbits_core::modules::read_run;
use corbits_core::ports::ReadRequest;
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, LocalRuntime, Removal, Stores};
use serde_json::Value;

fn values(events: &[Event]) -> Vec<Value> {
    events.iter().map(|event| json!(event)).collect()
}

fn holds(stored: &[Event], key: &str) -> bool {
    let scheme = Sha256Scheme::default();
    let verdict = verify_log(&values(stored), &[&scheme], Some(&[key.to_string()]));
    matches!(verdict, LogVerdict::Whole { .. })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let scheme = Sha256Scheme::default().signing_with(SigningKey::generate()?);
    let key = scheme.key().ok_or("it signs")?.to_string();
    let stores = Stores::in_memory().sealed_by(scheme).spill_over(0);

    let runtime = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new(["Your secret is safe."]))
        .build()?;
    let confidant = Agent::new("confidant").system_prompt("Listen.");
    let run = runtime.start(&confidant, "My PIN is 4921.").await?;
    println!("{:?}", run.ended().await?.status); // Completed

    let read = ReadRequest::new(run.id().clone());
    let before = stores.log.read(read.clone()).await?;
    println!("{}", holds(&before, &key)); // true
    let whole = json!(run.events().await?).to_string();
    println!("{}", whole.contains("PIN is 4921")); // true

    run.remove(&Removal::values()).await?;
    let after = stores.log.read(read).await?;
    let (last, rest) = after.split_last().ok_or("it has events")?;
    println!("{}", last.kind()); // values.erased
    println!("{}", json!(rest) == json!(before)); // true
    println!("{}", holds(&after, &key)); // true

    // Read whole again, the values are gone, and the read says which.
    let whole = values(&run.events().await?);
    println!("{}", json!(whole).to_string().contains("PIN is 4921")); // false
    let absent = read_run(&whole, &[])?.absent;
    let absent: Vec<_> = absent.iter().map(|value| &*value.kind).collect();
    println!("{}", absent.join("\n"));
    // run.started
    // turn.appended
    // outcome.inference.complete
    // turn.appended
    // run.completed
    Ok(())
}
