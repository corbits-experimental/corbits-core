//! What a log store decides, and the chain over a log.

use std::collections::{HashMap, VecDeque};

use serde::Deserialize;
use serde_json::{json, Value};

use super::fixtures::{scheme, StubScheme};
use super::{read, refused, Shown, Subject};
use crate::integrity::{append_sealed, verify_log, LogVerdict, Report, Scheme, SealedStore};
use crate::integrity_sha256::{event_link, event_text, Sha256Scheme};
use crate::json::{object, to_json};
use crate::ports::log::{append_verdict, LogFacts};
use crate::ports::{parse_append, AppendResult};

pub const SUBJECTS: &[(&str, Subject)] = &[
    ("log.append-verdict", append),
    ("integrity.seal", seal),
    ("integrity.sha256", sha256),
    ("integrity.verify-log", verify),
    ("integrity.door", door),
];

fn append(given: &Value) -> Shown {
    let request = parse_append(&given["request"])?;
    let placed: Option<HashMap<String, u64>> = read(&given["placed"])?;
    let placed = placed.unwrap_or_default();
    let facts = LogFacts {
        head: read(&given["head"])?,
        current: read(&given["current"])?,
        placed: &|id| placed.get(id).copied(),
    };
    Ok(match append_verdict(&facts, &request) {
        None => json!("write"),
        Some(AppendResult::Err(error)) => refused(to_json(&error).as_str().unwrap_or_default()),
        Some(answer) => json!(answer),
    })
}

fn seal(given: &Value) -> Shown {
    let scheme = scheme(given["scheme"].as_str().unwrap_or_default())?;
    Ok(scheme
        .seal(given.get("head"), read(&given["events"])?)?
        .into())
}

/// The `sha256` scheme's own bytes, links, seals and verdicts.
fn sha256(given: &Value) -> Shown {
    let (question, asked) = (given.as_object().into_iter().flatten())
        .find(|(key, _)| !matches!(key.as_str(), "crypto" | "signingKey" | "trusted"))
        .ok_or("it asks nothing")?;
    let scheme = |checks_proofs| Sha256Scheme {
        checks_proofs,
        ..Sha256Scheme::default()
    };
    Ok(match question.as_str() {
        "bytes" => json!({ "utf8": event_text(asked) }),
        "link" => json!(event_link(asked)),
        "seal" => {
            let scheme = Sha256Scheme {
                signing_key: read(&given["signingKey"])?,
                ..scheme(false)
            };
            let sealed = scheme.seal(None, read(asked)?)?;
            let shown = |event: &Value| {
                object([
                    ("prev", event.get("prev").cloned()),
                    ("link", Some(json!(event_link(event)))),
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
struct Scripted {
    asked: Vec<Value>,
    answers: VecDeque<Value>,
}

impl Scripted {
    fn next(&mut self, call: &str) -> Result<Value, String> {
        let answer = self.answers.pop_front().unwrap_or_default();
        if answer.get("rejects").is_some() {
            return Err("malformed".into());
        }
        let answer = answer.get(call).cloned();
        answer.ok_or_else(|| format!("the row scripts no answer to this {call}"))
    }
}

impl SealedStore for Scripted {
    fn append(&mut self, request: Value) -> Result<Value, String> {
        self.asked.push(json!({ "append": request }));
        self.next("append")
    }

    fn event_at(&mut self, run_id: &str, seq: u64) -> Result<Option<Value>, String> {
        let asked = json!({ "read": { "runId": run_id, "fromSeq": seq } });
        self.asked.push(asked);
        Ok(self.next("read")?.get(0).cloned())
    }
}

fn door(given: &Value) -> Shown {
    let mut store = Scripted {
        asked: Vec::new(),
        answers: read(&given["store"])?,
    };
    let requests: Vec<Value> = read(&given["requests"])?;
    let mut answers = Vec::new();
    for request in requests {
        let answer = append_sealed(&mut store, &StubScheme, request);
        answers.push(answer.unwrap_or_else(|why| json!({ "rejected": why })));
    }
    Ok(json!({ "asked": store.asked, "answers": answers }))
}
