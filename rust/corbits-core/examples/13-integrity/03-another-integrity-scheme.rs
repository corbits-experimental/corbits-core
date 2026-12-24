//! The integrity scheme is a trait, and nothing else in the crate knows how a
//! log is chained. This one is a keyed HMAC-SHA-256 chain: only someone who
//! holds the secret can extend it, or check it. It goes where the scheme of
//! `01-a-signed-log` does, in front of the log store. A reader that knows only
//! the default refuses its logs, and does not misread them.
//! `cargo run --example another-integrity-scheme`

use aws_lc_rs::hmac;
use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use corbits_core::event::NewEvent;
use corbits_core::integrity::{chain_content, verify_log, LogVerdict, Report, Scheme};
use corbits_core::integrity_sha256::Sha256Scheme;
use corbits_core::json::jcs;
use corbits_core::ports::PortCall;
use corbits_core::testing::Scripted;
use corbits_core::{async_trait, json, Agent, LocalRuntime, Stores};
use serde_json::Value;

struct HmacChain(hmac::Key);

impl HmacChain {
    fn new(secret: &str) -> Self {
        Self(hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()))
    }

    /// The `prev` of the event after `head`, or of a run's first.
    fn link(&self, head: Option<&Value>) -> String {
        let Some(head) = head else {
            return "hmac-start".into();
        };
        let tag = hmac::sign(&self.0, jcs(&chain_content(head)).as_bytes());
        format!("hmac-{}", BASE64_URL_SAFE_NO_PAD.encode(tag))
    }
}

#[async_trait]
impl Scheme for HmacChain {
    fn id(&self) -> &'static str {
        "hmac"
    }

    async fn seal(
        &self,
        head: Option<&NewEvent>,
        mut events: Vec<NewEvent>,
    ) -> PortCall<Vec<NewEvent>> {
        let mut head = head.map(|head| json!(head));
        for event in &mut events {
            event.prev = self.link(head.as_ref()).try_into().ok();
            event.proof = None;
            head = Some(json!(event));
        }
        Ok(events)
    }

    fn verify(&self, head: Option<&Value>, events: &[Value]) -> Report {
        let mut head = head;
        for (index, event) in events.iter().enumerate() {
            if event["prev"] != self.link(head) || event.get("proof").is_some() {
                let reason = "it does not follow its head".into();
                return Report::Broken { index, reason };
            }
            head = Some(event);
        }
        let signers = vec![None; events.len()];
        Report::Whole { signers }
    }
}

fn check(log: &[Value], scheme: &dyn Scheme) -> String {
    match verify_log(log, &[scheme], None) {
        LogVerdict::Whole { scheme, .. } => format!("whole, by {scheme}"),
        LogVerdict::Broken { reason, .. } => reason,
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let secret = "correct horse battery staple";
    let runtime = LocalRuntime::builder()
        .stores(Stores::in_memory().sealed_by(HmacChain::new(secret)))
        .inference(Scripted::new(["Hello!"]))
        .build()?;
    let agent = Agent::new("greeter").system_prompt("Be brief.");
    let run = runtime.start(&agent, "Hi.").await?;
    run.ended().await?;

    let events = run.events().await?;
    let log: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    println!("{}", check(&log, &HmacChain::new(secret))); // whole, by hmac
    println!("{}", check(&log, &HmacChain::new("another secret"))); // seq 2: it does not follow its head
    println!("{}", check(&log, &Sha256Scheme::default()));
    // seq 1: the log is chained with "hmac", not a scheme this reader knows
    Ok(())
}
