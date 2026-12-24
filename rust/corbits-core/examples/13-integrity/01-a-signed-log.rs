//! A log can carry its own evidence. With an integrity scheme in front of the
//! log store, each event holds `prev`, a hash of the event before it, so an
//! edit, a removal or a change of order shows. Given a signing key too, each
//! holds a `proof`: a signature by that key. Only the store's door has the key.
//! Whoever holds the log and the public key can check it.
//! `cargo run --example a-signed-log`

use corbits_core::crypto::SigningKey;
use corbits_core::integrity::{verify_log, LogVerdict, Scheme};
use corbits_core::integrity_sha256::Sha256Scheme;
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, LocalRuntime, Stores};
use serde_json::Value;

/// What a reader is told of a log, whose node signs with `key`.
fn check(log: &[Value], key: &str) -> String {
    let scheme = Sha256Scheme::default();
    match verify_log(log, &[&scheme], Some(&[key.to_string()])) {
        LogVerdict::Whole { .. } => "it holds".into(),
        LogVerdict::Broken { reason, .. } => reason,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let scheme = Sha256Scheme::default().signing_with(SigningKey::generate()?);
    let key = scheme.key().ok_or("it signs")?.to_string();

    let agent = Agent::new("greeter").system_prompt("Be brief.");
    let runtime = LocalRuntime::builder()
        .stores(Stores::in_memory().sealed_by(scheme))
        .inference(Scripted::new(["Hello!"]))
        .build()?;
    let run = runtime.start(&agent, "Hi.").await?;
    run.ended().await?;

    let events = run.events().await?;
    let mut log: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    println!("{}", check(&log, &key)); // it holds

    // Rewrite the reply after the fact, and its proof no longer holds.
    let reply = log
        .iter_mut()
        .find(|event| event["data"]["turn"]["role"] == "assistant")
        .ok_or("the agent replied")?;
    reply["data"]["turn"]["content"][0]["text"] = json!("Goodbye!");
    println!("{}", check(&log, &key)); // seq 6: its proof does not hold

    // A thief who signs the whole log anew does it with another key.
    let thief = Sha256Scheme::default().signing_with(SigningKey::generate()?);
    let bare = events.into_iter().map(|event| event.event).collect();
    let forged = thief.seal(None, bare).await?;
    let mut log: Vec<Value> = forged.iter().map(|event| json!(event)).collect();
    for (event, seq) in log.iter_mut().zip(1..) {
        event["seq"] = json!(seq);
    }
    println!("{}", check(&log, &key)); // seq 1: it is signed by a key not trusted
    Ok(())
}
