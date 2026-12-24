//! A message can be signed too, with nothing new in the protocol. The sender
//! signs it and puts the proof in its `payload`. An inbox in front of the real
//! one takes the message only when the proof holds and is by the key of the
//! person that `from` names, and refuses any other as `denied`. What it takes
//! it records with the person as `principal` and the proof in `sigs`, so the
//! log keeps the proof beside what it signs, for anyone to check again.
//! `cargo run --example signed-inputs`

use std::sync::Arc;

use corbits_core::crypto::{SigningKey, VerifyingKey};
use corbits_core::event::input::MessageInput;
use corbits_core::event::shapes::{InboundMessage, Proof, Sigs};
use corbits_core::event::{Input, IsoTime, NewInput, Payload};
use corbits_core::json::jcs;
use corbits_core::ports::node::{Listening, NodeInbox, Waiting};
use corbits_core::ports::{AckRequest, Inbox, PortCall, PullRequest, WaitingRequest};
use corbits_core::testing::Scripted;
use corbits_core::{async_trait, json, Agent, Failure, Id, LocalRuntime, Principal, Stores};

/// What a signature covers: the message but for its payload, where the proof
/// goes.
fn signed_bytes(message: &InboundMessage) -> Vec<u8> {
    let mut signed = message.clone();
    signed.payload = None;
    jcs(&json!(signed)).into_bytes()
}

/// The inbox of a node that knows its people by their keys.
struct Verifying {
    inbox: Arc<dyn NodeInbox>,
    people: Vec<(VerifyingKey, Principal)>,
}

impl Verifying {
    /// The message as it is recorded, when its sender signed it.
    fn verified(&self, mut said: MessageInput) -> Option<MessageInput> {
        let payload = said.message.payload.take()?;
        let proof: Proof = serde_json::from_value(payload.get("proof")?.clone()).ok()?;
        let signed = signed_bytes(&said.message);
        let mut people = self.people.iter();
        let (_, person) = people.find(|(key, _)| proof.holds_by(key, &signed))?;
        if said.message.from.as_deref() != Some(person.as_str()) {
            return None;
        }
        said.principal = Some(person.clone());
        said.sigs = Sigs::new(vec![proof]).ok();
        Some(said)
    }
}

#[async_trait]
impl NodeInbox for Verifying {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), Failure>> {
        let Ok(Payload::Input(Input::Message(said))) = input.payload() else {
            return self.inbox.push(run_id, input, not_before).await;
        };
        let Some(said) = self.verified(*said) else {
            let why = "the message is not signed by its sender";
            return Ok(Err(Failure::new("denied", why)));
        };
        let input = NewInput::new(json!({ "kind": "input.message", "data": said }));
        let input = input.expect("a message has an id");
        self.inbox.push(run_id, input, not_before).await
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        self.inbox.waiting(req).await
    }
    fn listen(&self) -> Listening<'_> {
        self.inbox.listen()
    }
    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.inbox.delete(run_id).await
    }
    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.inbox.close(run_id).await
    }
}

#[async_trait]
impl Inbox for Verifying {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.inbox.pull(req).await
    }
    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.inbox.ack(req).await
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let (ada, bob) = (SigningKey::generate()?, SigningKey::generate()?);
    let mut stores = Stores::in_memory();
    stores.inbox = Arc::new(Verifying {
        inbox: stores.inbox,
        people: vec![(ada.verifying_key(), Principal::new("ada")?)],
    });
    let clerk = Agent::new("clerk")
        .system_prompt("Note what Ada asks.")
        .conversation();
    let runtime = LocalRuntime::builder()
        .stores(stores)
        .inference(Scripted::new(["Ready.", "Noted."]))
        .build()?;
    let run = runtime.start(&clerk, "Start.").await?;
    run.settled().await?;

    let mut message = InboundMessage::from("Book the room.");
    message.from = Some("ada".into());
    let signed_by = |key: &SigningKey| {
        let mut signed = message.clone();
        let proof = json!({ "proof": key.prove(&signed_bytes(&message)) });
        signed.payload = proof.as_object().cloned();
        signed
    };
    run.send(signed_by(&ada)).await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Noted.

    // Bob signing as Ada, and a message with no proof, never reach the run.
    for message in [signed_by(&bob), message] {
        if let Err(why) = run.send(message).await {
            println!("{why}");
        }
    }
    // denied: the message is not signed by its sender
    // denied: the message is not signed by its sender

    // The log holds the one message taken, and its signature still holds.
    for event in run.events().await? {
        if let Payload::Input(Input::Message(taken)) = &event.payload {
            let proof = &taken.sigs.as_ref().ok_or("it is signed")?.as_slice()[0];
            println!("{:?}", taken.principal.as_deref()); // Some("ada")
            let signed = signed_bytes(&taken.message);
            println!("{}", proof.holds_by(&ada.verifying_key(), &signed)); // true
        }
    }
    Ok(())
}
