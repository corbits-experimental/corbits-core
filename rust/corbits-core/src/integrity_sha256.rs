//! The `sha256` integrity scheme (§2.4): each event links to the one before
//! it by the SHA-256 of its canonical JSON and, given a key, is signed.

use async_trait::async_trait;
use serde_json::Value;

use crate::crypto::{is_signed, SigningKey};
use crate::event::text::NonEmpty;
use crate::event::NewEvent;
use crate::hex;
use crate::integrity::{chain_content, Report, Scheme};
use crate::json::{jcs, to_json};
use crate::ports::PortCall;
use crate::sha256::sha256;

const TAG: &str = "sha256";

/// What a link covers, as text.
pub fn event_text(event: &Value) -> String {
    jcs(&chain_content(event))
}

/// The `prev` the event after this one carries.
pub fn event_link(event: &Value) -> String {
    let digest = sha256(event_text(event).as_bytes());
    format!("{TAG}-{}", hex::encode(&digest))
}

/// What a proof signs of an event.
fn statement(link: &str) -> Vec<u8> {
    format!("intx-event:{link}").into_bytes()
}

/// The `sha256` scheme: it links every event it seals, and signs them when
/// it is given a key.
///
/// ```
/// use corbits_core::crypto::SigningKey;
/// use corbits_core::integrity_sha256::Sha256Scheme;
///
/// # fn main() -> Result<(), corbits_core::crypto::CryptoError> {
/// let scheme = Sha256Scheme::default().signing_with(SigningKey::generate()?);
/// // What a reader of the log is given to trust.
/// assert!(scheme.key().is_some_and(|key| key.starts_with("ed25519-")));
/// # Ok(())
/// # }
/// ```
#[derive(Debug)]
pub struct Sha256Scheme {
    signer: Option<Signer>,
    checks_proofs: bool,
}

#[derive(Debug)]
struct Signer {
    key: SigningKey,
    /// As a proof names it.
    name: String,
}

/// Links only, and checks the proofs it reads.
impl Default for Sha256Scheme {
    fn default() -> Self {
        Self {
            signer: None,
            checks_proofs: true,
        }
    }
}

impl Sha256Scheme {
    /// Signs every event it seals with `key`.
    #[must_use]
    pub fn signing_with(mut self, key: SigningKey) -> Self {
        let name = key.verifying_key().tagged();
        self.signer = Some(Signer { key, name });
        self
    }

    /// Whether it checks the proofs it reads, as it does unless told not
    /// to. One it does not check it refuses.
    #[must_use]
    pub fn checking_proofs(mut self, checks: bool) -> Self {
        self.checks_proofs = checks;
        self
    }

    /// The key its proofs name, when it signs: what a reader passes
    /// [`verify_log`](crate::integrity::verify_log) as trusted.
    pub fn key(&self) -> Option<&str> {
        self.signer.as_ref().map(|signer| &*signer.name)
    }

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
}

fn text(tagged: String) -> NonEmpty {
    NonEmpty::new(tagged).expect("a tagged text is not empty")
}

fn proof_holds(proof: &Value, link: &str) -> bool {
    let (key, sig) = (proof["key"].as_str(), proof["sig"].as_str());
    key.zip(sig)
        .is_some_and(|(key, sig)| is_signed(key, sig, &statement(link)))
}

#[async_trait]
impl Scheme for Sha256Scheme {
    fn id(&self) -> &str {
        TAG
    }

    async fn seal(
        &self,
        head: Option<&NewEvent>,
        mut events: Vec<NewEvent>,
    ) -> PortCall<Vec<NewEvent>> {
        let mut before = Self::after(head.map(to_json).as_ref());
        for event in &mut events {
            event.prev = Some(text(before));
            event.proof = None;
            let link = event_link(&to_json(event));
            let signer = self.signer.as_ref();
            event.proof = signer.map(|signer| signer.key.prove(&statement(&link)));
            before = link;
        }
        Ok(events)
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::integrity::{verify_log, LogVerdict};

    fn event(id: &str) -> NewEvent {
        let event = json!({
            "v": 1, "runId": "run-1", "id": id, "at": "2026-12-09T10:00:00.000Z",
            "actor": { "executorId": "host", "lease": 2 },
            "kind": "checkpoint", "data": { "message": id },
        });
        serde_json::from_value(event).unwrap()
    }

    /// Sealed events as a store keeps them.
    fn stored(sealed: &[NewEvent]) -> Vec<Value> {
        let numbered = sealed.iter().zip(1..).map(|(event, seq)| {
            let mut event = to_json(event);
            event["seq"] = json!(seq);
            event
        });
        numbered.collect()
    }

    fn broken_at(verdict: &LogVerdict) -> Option<u64> {
        match verdict {
            LogVerdict::Whole { .. } => None,
            LogVerdict::Broken { seq, .. } => Some(*seq),
        }
    }

    /// A scheme of someone's own may hash the text and not the canonical one.
    #[test]
    fn what_a_link_covers_keeps_the_order_of_its_keys() {
        let mut event = stored(&[event("a")]).remove(0);
        event["later"] = json!(1);
        let covered = chain_content(&event).to_string();
        let without = event.to_string().replace("\"seq\":1,", "");
        assert_eq!(covered, without);
    }

    /// The vector of `integrity/sha256.jsonl#seal-signs-every-event`.
    #[tokio::test]
    async fn seals_and_signs_as_the_shared_vector_does() {
        let key = "MC4CAQAwBQYDK2VwBCIEIGl19YCrvV/sOYBuA+v7xWVQVe34BGFyiaq5RZxxZL/I";
        let key = SigningKey::from_pkcs8_base64(key).unwrap();
        let scheme = Sha256Scheme::default().signing_with(key);
        let sealed = scheme.seal(None, vec![event("e1"), event("e2")]).await;
        let sealed = stored(&sealed.unwrap());
        assert_eq!(
            sealed[1]["prev"],
            "sha256-b37cddff4c6882f52a3aef9fb0f25d2137ba092b8bfcf2ea6625120595f66e06"
        );
        assert_eq!(
            sealed[0]["proof"],
            json!({
                "key": "ed25519-rEYQ3LEWhYIzxo+0pKmxcQMU8ZmQxweqLym18picI2c=",
                "sig": "JFhq0KpfPNZFtwRCo4UllXwhiY+6ALgzN6I1lyZ93gVLn/b1Bt2plg62ySNtkG6ivfBzQjFOHuWDUGBxr7UECQ==",
            })
        );
        let trusted = [scheme.key().unwrap().to_string()];
        let mut tampered = sealed.clone();
        let whole = verify_log(&sealed, &[&scheme], Some(&trusted));
        assert_eq!(broken_at(&whole), None);
        tampered[1]["data"]["message"] = json!("another");
        let broken = verify_log(&tampered, &[&scheme], Some(&trusted));
        assert_eq!(broken_at(&broken), Some(2));
    }

    #[tokio::test]
    async fn a_proof_given_is_dropped_when_it_signs_none() {
        let mut given = event("e1");
        given.proof = serde_json::from_value(json!({ "key": "k", "sig": "s" })).unwrap();
        let scheme = Sha256Scheme::default();
        let sealed = stored(&scheme.seal(None, vec![given]).await.unwrap());
        assert_eq!(sealed[0].get("proof"), None);
        assert_eq!(broken_at(&verify_log(&sealed, &[&scheme], None)), None);
    }

    #[tokio::test]
    async fn an_integer_spelled_with_a_fraction_verifies() {
        let scheme = Sha256Scheme::default();
        let sealed = scheme.seal(None, vec![event("e1")]).await.unwrap();
        let mut sealed = stored(&sealed);
        sealed[0]["v"] = json!(1.0);
        sealed[0]["seq"] = json!(1.0);
        assert_eq!(broken_at(&verify_log(&sealed, &[&scheme], None)), None);
        sealed[0]["v"] = json!(2);
        assert_eq!(broken_at(&verify_log(&sealed, &[&scheme], None)), Some(1));
    }
}
