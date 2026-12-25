//! What a log store decides, and the chain over a log.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::fixtures::{scheme, StubScheme};
use crate::json::{object, to_json};
use crate::subject::{read, text, Shown, Subject};
use corbits_core::crypto::{SigningKey, VerifyingKey};
use corbits_core::event::{Event, NewEvent};
use corbits_core::integrity::{verify_log, LogVerdict, Report, Scheme, SealingLog};
use corbits_core::integrity_sha256::{event_link, event_text, Sha256Scheme};
use corbits_core::ports::log::{append_verdict, LogFacts};
use corbits_core::ports::{
    parse_append, AppendRequest, AppendResult, LogStore, PortCall, PortError, ReadRequest,
};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("log.append-verdict", append),
    ("integrity.seal", seal),
    ("integrity.sha256", sha256),
    ("integrity.verify-log", verify),
    ("integrity.door", door),
];

fn append(given: &Value) -> Shown {
    let request = parse_append(&given["request"]).map_err(|issues| issues.to_string())?;
    let placed: Option<HashMap<String, u64>> = read(&given["placed"])?;
    let placed = placed.unwrap_or_default();
    let facts = LogFacts {
        head: read(&given["head"])?,
        current: read(&given["current"])?,
        placed: &|id| placed.get(id).copied(),
    };
    Ok(match append_verdict(&facts, &request) {
        None => json!("write"),
        Some(error @ AppendResult::Err(_)) => {
            json!({ "refused": { "code": to_json(&error)["error"] } })
        }
        Some(answer) => json!(answer),
    })
}

fn seal(given: &Value) -> Shown {
    let scheme = scheme(text(given, "scheme")?)?;
    let head: Option<NewEvent> = read(&given["head"])?;
    let sealed = answered(scheme.seal(head.as_ref(), read(&given["events"])?))?;
    Ok(to_json(&sealed))
}

/// What a call of a port answers. Nothing a row asks here waits.
fn answered<T>(call: impl Future<Output = PortCall<T>>) -> Result<T, String> {
    let runtime = tokio::runtime::Builder::new_current_thread().build();
    let runtime = runtime.map_err(|error| error.to_string())?;
    runtime.block_on(call).map_err(|error| error.to_string())
}

/// The signing key of a row, as the crypto port's `KeyPair`.
fn signing_key(given: &Value) -> Result<SigningKey, String> {
    let text: String = read(&given["privateKey"])?;
    let key = SigningKey::from_pkcs8_base64(&text).map_err(|error| error.to_string())?;
    let public: VerifyingKey = read(&given["publicKey"])?;
    if key.verifying_key() != public {
        return Err("the public key is not the private key's".into());
    }
    Ok(key)
}

/// The `sha256` scheme's own bytes, links, seals and verdicts.
fn sha256(given: &Value) -> Shown {
    let (question, asked) = (given.as_object().into_iter().flatten())
        .find(|(key, _)| !matches!(key.as_str(), "crypto" | "signingKey" | "trusted"))
        .ok_or("it asks nothing")?;
    let scheme = |checks| Sha256Scheme::default().checking_proofs(checks);
    Ok(match question.as_str() {
        "bytes" => json!({ "utf8": event_text(asked) }),
        "link" => json!(event_link(asked)),
        "seal" => {
            let mut scheme = scheme(false);
            if let Some(key) = given.get("signingKey") {
                scheme = scheme.signing_with(signing_key(key)?);
            }
            let sealed = answered(scheme.seal(None, read(asked)?))?;
            let shown = |event: &NewEvent| {
                let event = to_json(event);
                object([
                    ("prev", event.get("prev").cloned()),
                    ("link", Some(json!(event_link(&event)))),
                    ("proof", event.get("proof").cloned()),
                ])
            };
            sealed.iter().map(shown).collect()
        }
        "verify" => {
            let events: Vec<Value> = read(asked)?;
            match scheme(given["crypto"] == true).verify(None, &events) {
                Report::Whole { signers } => json!({ "ok": true, "signers": signers }),
                Report::Broken { index, .. } => json!({ "ok": false, "index": index }),
            }
        }
        "verifyLog" => {
            let trusted: Option<Vec<String>> = read(&given["trusted"])?;
            let events: Vec<Value> = read(asked)?;
            match verify_log(&events, &[&scheme(true)], trusted.as_deref()) {
                LogVerdict::Whole { signers, .. } => json!({ "ok": true, "signers": signers }),
                LogVerdict::Broken { seq, .. } => json!({ "ok": false, "seq": seq }),
            }
        }
        other => return Err(format!("no question {other}")),
    })
}

#[derive(Deserialize)]
struct VerifyGiven {
    schemes: Vec<String>,
    #[serde(default)]
    trusted: Option<Vec<String>>,
    events: Vec<Value>,
}

fn verify(given: &Value) -> Shown {
    let VerifyGiven {
        schemes,
        trusted,
        events,
    } = read(given)?;
    let schemes = schemes.iter().map(|id| scheme(id));
    let schemes: Vec<&dyn Scheme> = schemes.collect::<Result<_, _>>()?;
    Ok(match verify_log(&events, &schemes, trusted.as_deref()) {
        LogVerdict::Whole { scheme, signers } => {
            json!({ "ok": true, "scheme": scheme, "signers": signers })
        }
        LogVerdict::Broken { seq, .. } => json!({ "ok": false, "seq": seq }),
    })
}

/// A store that answers as a row scripts it and keeps what it was asked.
#[derive(Clone)]
struct Scripted(Arc<Mutex<Script>>);

struct Script {
    asked: Vec<Value>,
    answers: VecDeque<Value>,
}

impl Scripted {
    /// The row's answer to `call`, whose request is kept.
    fn next<T: DeserializeOwned>(&self, call: &str, request: &Value) -> PortCall<T> {
        let mut script = self.0.lock().expect("no holder of the lock panics");
        script.asked.push(json!({ call: request }));
        let answer = script.answers.pop_front().unwrap_or_default();
        if answer.get("rejects").is_some() {
            return Err(PortError::new("malformed"));
        }
        let answer = answer
            .get(call)
            .ok_or_else(|| PortError::new(format!("the row scripts no answer to this {call}")))?;
        read(answer).map_err(PortError::new)
    }
}

#[async_trait]
impl LogStore for Scripted {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.next("append", &to_json(&req))
    }

    async fn read(&self, mut req: ReadRequest) -> PortCall<Vec<Event>> {
        // How many events the door asks for is its own.
        req.limit = None;
        self.next("read", &to_json(&req))
    }
}

fn door(given: &Value) -> Shown {
    let script = Arc::new(Mutex::new(Script {
        asked: Vec::new(),
        answers: read(&given["store"])?,
    }));
    let door = SealingLog::new(Scripted(script.clone()), Arc::new(StubScheme));
    let requests: Vec<AppendRequest> = read(&given["requests"])?;
    let mut answers = Vec::new();
    for request in requests {
        answers.push(match answered(door.append(request)) {
            Ok(answer) => to_json(&answer),
            Err(why) => json!({ "rejected": why }),
        });
    }
    let script = script.lock().expect("no holder of the lock panics");
    Ok(json!({ "asked": script.asked, "answers": answers }))
}
