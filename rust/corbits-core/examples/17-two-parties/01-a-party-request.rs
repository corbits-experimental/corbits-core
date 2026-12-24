//! Two parties. Acme asks Globex's node for work, and later whoever holds only
//! the log can check who asked whom for what. Acme has no account at Globex:
//! its key is its name, the run's `principal`. It signs the short fields of its
//! request and of its answer to a gate, and the signatures travel in `sigs`,
//! which the crate carries and never reads. Globex's door is a function in
//! front of `node().start`, where a server of yours would have it. It lets in
//! only the parties Globex knows. Globex's own key signs the log. What is signed
//! and how is this file's convention, and nothing of the crate's.
//! `cargo run --example a-party-request`

use std::collections::BTreeMap;
use std::time::{Duration, SystemTime};

use aws_lc_rs::digest::{digest, SHA256};
use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use corbits_core::blobs::store::random_bytes;
use corbits_core::crypto::{SigningKey, VerifyingKey};
use corbits_core::event::decision::RunStarted;
use corbits_core::event::shapes::{Sigs, Trigger};
use corbits_core::event::{Decision, Event, Input, IsoTime, Payload};
use corbits_core::integrity::{verify_log, LogVerdict};
use corbits_core::integrity_sha256::Sha256Scheme;
use corbits_core::json::jcs;
use corbits_core::node::start::StartRequest;
use corbits_core::node::NodeError;
use corbits_core::ports::driven::CancellationToken;
use corbits_core::ports::ReadRequest;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::time::{instant_ms, iso};
use corbits_core::{json, tool, Agent, GateAnswer, Id, LocalRuntime, Removal, Stores};
use serde_json::Value;

type Error = Box<dyn std::error::Error>;

/// The labels of a request: whom it is for, its input's hash, and until when it
/// holds.
const TO: &str = "id.to";
const INPUT: &str = "id.input";
const UNTIL: &str = "id.until";

fn hash(value: &Value) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(digest(&SHA256, jcs(value).as_bytes()))
}

/// A party's name is its public key.
fn party(key: &SigningKey) -> String {
    key.verifying_key().tagged()
}

fn sign(key: &SigningKey, statement: &Value) -> Result<Sigs, Error> {
    Ok(Sigs::new(vec![key.prove(jcs(statement).as_bytes())])?)
}

fn is_signed(statement: &Value, party: &str, sigs: Option<&Sigs>) -> bool {
    let Some([proof]) = sigs.map(Sigs::as_slice) else {
        return false;
    };
    let key = VerifyingKey::from_tagged(party);
    key.is_ok_and(|key| proof.holds_by(&key, jcs(statement).as_bytes()))
}

/// What a request says, of a start at the door or of a run in its log. The
/// input is there by its hash alone, so the signature can be checked still when
/// the input is erased.
struct Request<'a> {
    party: &'a str,
    director: &'a str,
    labels: BTreeMap<&'a str, &'a str>,
    sigs: Option<&'a Sigs>,
}

impl<'a> Request<'a> {
    fn of_start(start: &'a StartRequest) -> Self {
        let labels = start.labels.iter().flatten();
        Self {
            party: start.principal.as_deref().unwrap_or_default(),
            director: &start.director_ref,
            labels: labels.map(|(name, value)| (&**name, &**value)).collect(),
            sigs: start.sigs.as_ref(),
        }
    }

    fn of_run(started: &'a RunStarted) -> Self {
        // The node adds one of its own, `run.root`, which nobody signed.
        let labels = started.labels.iter().flatten();
        let labels = labels.filter(|(name, _)| name.starts_with("id."));
        Self {
            party: started.principal.as_deref().unwrap_or_default(),
            director: &started.director_ref,
            labels: labels.map(|(name, value)| (&**name, &**value)).collect(),
            sigs: started.sigs.as_ref(),
        }
    }

    fn statement(&self) -> Value {
        json!({ "party": self.party, "director": self.director, "labels": self.labels })
    }

    /// The run it is, so the same request twice is refused as `run-exists`.
    fn run_id(&self) -> String {
        format!("req-{}", hash(&self.statement()))
    }

    fn is_of(&self, input: &Value) -> bool {
        self.labels.get(INPUT) == Some(&&*hash(input))
    }

    /// Why it is no request to `me` at that time.
    fn problem(&self, me: &str, at: &IsoTime) -> Option<&'static str> {
        let until = self.labels.get(UNTIL).copied().unwrap_or_default();
        let until = IsoTime::new(until).ok();
        if self.labels.get(TO) != Some(&me) {
            Some("it is for another party")
        } else if until.and_then(|until| instant_ms(&until)) < instant_ms(at) {
            Some("it had expired")
        } else if !is_signed(&self.statement(), self.party, self.sigs) {
            Some("its signature does not hold")
        } else {
            None
        }
    }
}

/// Acme's side: a request for a quote, signed.
fn request(from: &SigningKey, to: &str, until: SystemTime) -> Result<StartRequest, Error> {
    // Without a secret beside it, a short input is guessed from its hash.
    let salt = BASE64_URL_SAFE_NO_PAD.encode(random_bytes::<16>());
    let payload = json!({ "salt": salt, "input": "Quote 400 M8 bolts." });
    let labels = [
        (TO, to.to_string()),
        (INPUT, hash(&payload)),
        (UNTIL, iso(until).to_string()),
    ];
    let trigger = Trigger {
        kind: "manual".to_string().try_into()?,
        payload,
    };
    let mut start = StartRequest::new("quoter".try_into()?, trigger);
    start.principal = Some(party(from).try_into()?);
    start.labels = Some(labels.map(|(name, value)| (name.into(), value)).into());
    let (statement, run_id) = {
        let asked = Request::of_start(&start);
        (asked.statement(), asked.run_id())
    };
    start.run_id = Some(run_id.try_into()?);
    start.sigs = Some(sign(from, &statement)?);
    Ok(start)
}

/// What a party signs of its answer to a gate.
fn answer_statement(party: &str, to: &str, run: &Id, gate: &Id, answer: &GateAnswer) -> Value {
    json!({
        "party": party, "to": to, "run": run, "gate": gate,
        "decision": answer.decision, "reason": answer.reason,
    })
}

/// Globex's node, with its door.
struct Globex {
    runtime: LocalRuntime,
    name: String,
    /// The parties it deals with.
    customers: Vec<String>,
}

impl Globex {
    async fn start(&self, start: StartRequest) -> Result<Id, String> {
        let asked = Request::of_start(&start);
        if let Some(problem) = asked.problem(&self.name, &iso(SystemTime::now())) {
            return Err(problem.into());
        }
        if !self.customers.iter().any(|known| known == asked.party) {
            return Err("it is from a party this node does not deal with".into());
        }
        if !asked.is_of(&start.trigger.payload) || start.run_id.as_deref() != Some(&asked.run_id())
        {
            return Err("its input or its run id is not the one it signed".into());
        }
        let stop = CancellationToken::new();
        let started = self.runtime.node().start(start, &stop);
        started.await.map_err(|why| match why {
            NodeError::Refused(why) => why.code().unwrap_or("refused").into(),
            other => other.to_string(),
        })
    }
}

/// What a reader finds who holds a run's log, as stored and with the values
/// that are left in it, and Globex's key.
fn read(stored: &[Event], events: &[Event], globex: &str) -> Vec<String> {
    let log: Vec<Value> = stored.iter().map(|event| json!(event)).collect();
    let scheme = Sha256Scheme::default();
    let verdict = verify_log(&log, &[&scheme], Some(&[globex.to_string()]));
    let mut found = Vec::new();
    if let LogVerdict::Whole { .. } = verdict {
        found.push("Globex signed the log".into());
    }
    for event in events {
        match &event.payload {
            Payload::Decision(Decision::RunStarted(start)) => {
                let asked = Request::of_run(start);
                let problem = asked.problem(globex, &event.at);
                found.push(problem.unwrap_or("Acme signed the request").into());
                let input = &start.trigger.payload;
                found.push(if asked.is_of(input) {
                    format!("it asked: {}", input["input"])
                } else {
                    "its input is erased".into()
                });
            }
            Payload::Input(Input::Answer(given)) => {
                let answer = &given.answer;
                let party = answer.principal.as_deref().unwrap_or_default();
                let said = answer_statement(party, globex, &event.run_id, &given.gate_id, answer);
                if is_signed(&said, party, answer.sigs.as_ref()) {
                    let reason = answer.reason.as_deref().unwrap_or_default();
                    found.push(format!("Acme signed its answer: {reason}"));
                }
            }
            _ => {}
        }
    }
    found
}

/// Reserves the stock.
#[tool(needs_approval)]
fn reserve() -> String {
    "Reserved.".into()
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    let (acme, globex) = (SigningKey::generate()?, SigningKey::generate()?);
    let name = party(&globex);

    // Every value moves out of the log, so an erasure takes all of them.
    let scheme = Sha256Scheme::default().signing_with(globex);
    let stores = Stores::in_memory().sealed_by(scheme).spill_over(0);
    let quoter = Agent::new("quoter")
        .system_prompt("Quote.")
        .tool(reserve::tool());
    let runtime = LocalRuntime::builder()
        .stores(stores.clone())
        .director(quoter)
        .inference(Scripted::new([
            call_tool("reserve", ()),
            say("400 bolts at 40 EUR, reserved."),
        ]))
        .build()?;
    let customers = vec![party(&acme)];
    let node = Globex {
        runtime,
        name,
        customers,
    };

    let in_a_minute = SystemTime::now() + Duration::from_secs(60);
    let asked = request(&acme, &node.name, in_a_minute)?;
    let id = node.start(asked.clone()).await?;

    // The agent asks before it reserves, and Acme signs its yes.
    let run = node.runtime.open(&id).await?;
    let gate = run.gate("reserve").await?;
    let mut yes = GateAnswer::approved();
    yes.reason = Some("at 40 EUR".into());
    let statement = answer_statement(&party(&acme), &node.name, &id, &gate.gate_id, &yes);
    yes.principal = Some(party(&acme).try_into()?);
    yes.sigs = Some(sign(&acme, &statement)?);
    run.answer(&gate, yes).await?;
    println!("{}", run.output::<String>().await?); // 400 bolts at 40 EUR, reserved.

    let log = ReadRequest::new(id.clone());
    let events = stores.log.read(log.clone()).await?;
    let found = read(&events, &run.events().await?, &node.name);
    println!("{}", found.join("\n"));
    // Globex signed the log
    // Acme signed the request
    // it asked: "Quote 400 M8 bolts."
    // Acme signed its answer: at 40 EUR

    // The content is erased, and who asked and who agreed is still shown.
    run.remove(&Removal::values()).await?;
    let events = stores.log.read(log).await?;
    let found = read(&events, &run.events().await?, &node.name);
    println!("{}", found.join("\n"));
    // Globex signed the log
    // Acme signed the request
    // its input is erased
    // Acme signed its answer: at 40 EUR

    // What the door refuses, saying why.
    println!("{:?}", node.start(asked.clone()).await); // Err("run-exists")
    let mut forged = asked;
    forged.director_ref = "buyer".try_into()?;
    println!("{:?}", node.start(forged).await); // Err("its signature does not hold")
    let an_hour_ago = SystemTime::now() - Duration::from_secs(3_600);
    let stale = request(&acme, &node.name, an_hour_ago)?;
    println!("{:?}", node.start(stale).await); // Err("it had expired")
    let other = SigningKey::generate()?;
    let misdirected = request(&acme, &party(&other), in_a_minute)?;
    println!("{:?}", node.start(misdirected).await); // Err("it is for another party")
    let stranger = request(&other, &node.name, in_a_minute)?;
    println!("{:?}", node.start(stranger).await); // Err("it is from a party this node does not deal with")
    Ok(())
}
