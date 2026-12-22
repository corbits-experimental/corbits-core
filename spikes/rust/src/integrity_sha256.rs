//! The `sha256` integrity scheme (§2.4): each event links to the one before
//! it by the SHA-256 of its canonical JSON and, given a key, is signed.

use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::{json, Value};

use crate::crypto::{self, CryptoError, KeyPair};
use crate::hex;
use crate::integrity::{chain_content, Report, Scheme};
use crate::json::jcs;
use crate::sha256::sha256;

const TAG: &str = "sha256";
const KEY_TAG: &str = "ed25519-";

/// What a link covers, as text.
pub fn event_text(event: &Value) -> String {
    jcs(&chain_content(event))
}

pub fn event_link(event: &Value) -> String {
    let digest = sha256(event_text(event).as_bytes());
    format!("{TAG}-{}", hex::encode(&digest))
}

/// What a proof signs of an event.
fn statement(link: &str) -> Vec<u8> {
    format!("intx-event:{link}").into_bytes()
}

#[derive(Default)]
pub struct Sha256Scheme {
    /// Signs what it seals.
    pub signing_key: Option<KeyPair>,
    /// Whether it checks proofs; one it cannot check it refuses.
    pub checks_proofs: bool,
}

impl Sha256Scheme {
    fn after(head: Option<&Value>) -> String {
        head.map_or_else(|| format!("{TAG}-{}", "0".repeat(64)), event_link)
    }

    fn refusal(&self, event: &Value, expected: &str, link: &str) -> Option<String> {
        let Some(prev) = event["prev"].as_str() else {
            return Some("it carries no prev".into());
        };
        if !prev.starts_with("sha256-") {
            return Some(format!("its prev is not a {TAG} link"));
        }
        if prev != expected {
            return Some("its prev is not the hash of the event before it".into());
        }
        let proof = event.get("proof")?;
        if !self.checks_proofs {
            return Some("its proof cannot be checked without a crypto port".into());
        }
        (!proof_holds(proof, link)).then(|| "its proof does not hold".into())
    }

    fn proof(key: &KeyPair, link: &str) -> Result<Value, CryptoError> {
        let signature = crypto::sign(&key.private_key, &statement(link))?;
        let key = format!("{KEY_TAG}{}", key.public_key);
        Ok(json!({ "key": key, "sig": BASE64_STANDARD.encode(signature) }))
    }
}

fn proof_holds(proof: &Value, link: &str) -> bool {
    let key = proof["key"]
        .as_str()
        .and_then(|key| key.strip_prefix(KEY_TAG));
    let signature = proof["sig"].as_str();
    let signature = signature.and_then(|sig| BASE64_STANDARD.decode(sig).ok());
    key.zip(signature).is_some_and(|(key, signature)| {
        crypto::verify(key, &statement(link), &signature).unwrap_or(false)
    })
}

impl Scheme for Sha256Scheme {
    fn id(&self) -> &str {
        TAG
    }

    fn seal(&self, head: Option<&Value>, events: Vec<Value>) -> Result<Vec<Value>, String> {
        let mut before = Self::after(head);
        let mut sealed = Vec::with_capacity(events.len());
        for mut event in events {
            event["prev"] = json!(before);
            let link = event_link(&event);
            if let Some(key) = &self.signing_key {
                let proof = Self::proof(key, &link).map_err(|error| error.to_string())?;
                event["proof"] = proof;
            }
            sealed.push(event);
            before = link;
        }
        Ok(sealed)
    }

    fn verify(&self, head: Option<&Value>, events: &[Value]) -> Report {
        let mut before = Self::after(head);
        for (index, event) in events.iter().enumerate() {
            let link = event_link(event);
            if let Some(reason) = self.refusal(event, &before, &link) {
                return Report::Broken { index, reason };
            }
            before = link;
        }
        let signer = |event: &Value| event["proof"]["key"].as_str().map(str::to_string);
        Report::Whole {
            signers: events.iter().map(signer).collect(),
        }
    }
}
