//! The stores and the crypto port, each operation by its name.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::outcome::{decoded, encoded, Outcome, Pieces};
use crate::json::to_json;
use crate::shapes as wire;
use corbits_core::blobs::store::{
    BlobPart, BlobStore, BlobWriter, Deleting, MemoryBlobs, PutError,
};
use corbits_core::crypto::{CryptoError, OpeningKey, SealingKey, SigningKey, VerifyingKey};
use corbits_core::event::issues::Issues;
use corbits_core::event::{Id, IsoTime, NewInput};
use corbits_core::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use corbits_core::ports::{
    parse_append, Inbox, Lease, LogStore, NodeInbox, NodeLease, NodeLog, PortError,
};
use corbits_core::time::Clock;
use corbits_core::wire_shapes::{closed, lenient};

pub(super) struct Stores {
    pub log: Arc<MemoryLogStore>,
    pub lease: Arc<MemoryLease>,
    pub inbox: Arc<MemoryInbox>,
    pub blobs: Arc<MemoryBlobs>,
}

/// Why an operation answers nothing.
pub(super) enum Refusal {
    Code(&'static str),
    Unknown,
}

impl From<PortError> for Refusal {
    fn from(_: PortError) -> Self {
        Refusal::Code("port-error")
    }
}

impl From<CryptoError> for Refusal {
    fn from(_: CryptoError) -> Self {
        Refusal::Code("invalid-request")
    }
}

/// A request that is not of its shape.
impl From<String> for Refusal {
    fn from(_: String) -> Self {
        Refusal::Code("invalid-request")
    }
}

impl From<Issues> for Refusal {
    fn from(_: Issues) -> Self {
        Refusal::Code("invalid-request")
    }
}

impl From<PutError> for Refusal {
    fn from(error: PutError) -> Self {
        Refusal::Code(match error {
            PutError::Size(_) => "blob-size",
            PutError::TooLarge { .. } => "too-large",
            PutError::Closed(_) => "run-closed",
            _ => "port-error",
        })
    }
}

type Answered = Result<Value, Refusal>;

fn read<T: DeserializeOwned>(with: Value) -> Result<T, String> {
    serde_json::from_value(with).map_err(|error| error.to_string())
}

fn field<T: DeserializeOwned>(with: &Value, name: &str) -> Result<T, String> {
    read(with[name].clone())
}

fn run_of(with: &Value) -> Result<Id, String> {
    field(with, "runId")
}

impl Stores {
    pub fn new(clock: &Clock) -> Self {
        Self {
            log: Arc::default(),
            lease: Arc::new(MemoryLease::new(clock.clone())),
            inbox: Arc::new(MemoryInbox::new(clock.clone())),
            blobs: Arc::default(),
        }
    }

    pub async fn call(&self, operation: &str, with: Value, pieces: Option<Pieces>) -> Outcome {
        let answered = match operation.split_once('.') {
            Some(("log-store", op)) => self.log_store(op, with).await,
            Some(("lease", op)) => self.lease(op, with).await,
            Some(("inbox", op)) => self.inbox(op, with).await,
            Some(("blobs", "put")) => self.put(with, pieces).await,
            Some(("blobs", op)) => self.blobs(op, with).await,
            Some(("crypto", op)) => crypto(op, &with),
            _ => Err(Refusal::Unknown),
        };
        match answered {
            Ok(answer) => Outcome::Answer(answer),
            Err(Refusal::Code(code)) => Outcome::Refused(code),
            Err(Refusal::Unknown) => Outcome::Unsupported(format!("no operation {operation}")),
        }
    }

    async fn log_store(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "append" => to_json(&self.log.append(parse_append(&with)?).await?),
            "read" => to_json(&self.log.read(lenient(with)?).await?),
            "head" => to_json(&self.log.head(&run_of(&with)?).await?),
            "list-runs" => to_json(&self.log.list_runs(lenient(with)?).await?),
            "delete" => to_json(&self.log.delete(&run_of(&with)?).await?),
            _ => return Err(Refusal::Unknown),
        })
    }

    async fn lease(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "acquire" => to_json(&self.lease.acquire(lenient(with)?).await?),
            "renew" => to_json(&self.lease.renew(lenient(with)?).await?),
            "release" => to_json(&self.lease.release(lenient(with)?).await?),
            "abandoned" => to_json(&self.lease.abandoned(lenient(with)?).await?),
            "holder" => to_json(&self.lease.holder(&run_of(&with)?).await?),
            "listen" => to_json(&self.lease.listen().await?),
            _ => return Err(Refusal::Unknown),
        })
    }

    async fn inbox(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "push" => {
                let input: NewInput = field(&with, "input")?;
                let not_before: Option<IsoTime> = field(&with, "notBefore")?;
                let pushed = self.inbox.push(&run_of(&with)?, input, not_before).await?;
                match pushed {
                    Ok(()) => json!({ "ok": true }),
                    Err(refused) => json!({ "ok": false, "error": refused }),
                }
            }
            "pull" => to_json(&self.inbox.pull(lenient(with)?).await?),
            "ack" => to_json(&self.inbox.ack(lenient(with)?).await?),
            "waiting" => to_json(&self.inbox.waiting(lenient(with)?).await?),
            "listen" => to_json(&self.inbox.listen().await?),
            "delete" => to_json(&NodeInbox::delete(&*self.inbox, &run_of(&with)?).await?),
            "close" => to_json(&NodeInbox::close(&*self.inbox, &run_of(&with)?).await?),
            _ => return Err(Refusal::Unknown),
        })
    }

    async fn put(&self, mut with: Value, pieces: Option<Pieces>) -> Answered {
        let restored = with["stored"] == true;
        if let Some(with) = with.as_object_mut() {
            with.shift_remove("stored");
        }
        let head: wire::PutBlobHead = closed(with)?;
        let mut writer = if restored {
            BlobWriter::restoring(head.size)
        } else {
            BlobWriter::new(head.size)
        };
        let mut pieces = pieces.ok_or("a put has bytes".to_string())?;
        loop {
            match pieces.next().await {
                Ok(Some(bytes)) => writer.write(&bytes)?,
                Ok(None) => break,
                Err(()) => return Err(Refusal::Code("port-error")),
            }
        }
        Ok(to_json(&self.blobs.commit(&head.run_id, writer)?))
    }

    async fn blobs(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "get" => {
                let asked: wire::GetBlobRequest = closed(with)?;
                let part = match (asked.stored, asked.range) {
                    (Some(_), _) => BlobPart::Stored,
                    (None, Some(range)) => BlobPart::Range(range),
                    (None, None) => BlobPart::Content,
                };
                let held = self.blobs.get(&asked.run_id, &asked.blob, part).await?;
                held.map_or(
                    Value::Null,
                    |held| json!({ "size": held.size, "bytes": encoded(&held.bytes) }),
                )
            }
            "stat" => {
                let asked: wire::StatBlobsRequest = closed(with)?;
                let ids: Vec<String> = asked.ids.iter().map(ToString::to_string).collect();
                to_json(&self.blobs.stat(&asked.run_id, &ids).await?)
            }
            "delete" => {
                let names = |ids: Vec<_>| ids.iter().map(ToString::to_string).collect();
                let (run_id, which) = match closed(with)? {
                    wire::DeleteBlobsRequest::Except(asked) => {
                        (asked.run_id, Deleting::Except(names(asked.except)))
                    }
                    wire::DeleteBlobsRequest::Only(asked) => {
                        let ids = asked.ids.map(names);
                        (asked.run_id, ids.map_or(Deleting::All, Deleting::Only))
                    }
                };
                to_json(&self.blobs.delete(&run_id, &which).await?)
            }
            "close" => {
                let asked: wire::RunRequest = closed(with)?;
                to_json(&self.blobs.close(&asked.run_id).await?)
            }
            _ => return Err(Refusal::Unknown),
        })
    }
}

fn crypto(op: &str, with: &Value) -> Answered {
    let text = |name: &str| -> Result<String, String> { field(with, name) };
    let bytes = |name: &str| decoded(&with[name]);
    Ok(match op {
        "generate-signing-key-pair" => {
            let key = SigningKey::generate()?;
            json!({ "publicKey": key.verifying_key(), "privateKey": *key.to_pkcs8_base64()? })
        }
        "generate-sealing-key-pair" => {
            let key = OpeningKey::generate()?;
            json!({ "publicKey": key.sealing_key(), "privateKey": *key.to_pkcs8_base64()? })
        }
        "sign" => {
            let key = SigningKey::from_pkcs8_base64(&text("privateKey")?)?;
            encoded(&key.sign(&bytes("content")?))
        }
        "verify" => {
            let key: VerifyingKey = text("publicKey")?.parse()?;
            json!(key.verify(&bytes("content")?, &bytes("signature")?))
        }
        "seal" => {
            let key: SealingKey = text("recipientPublicKey")?.parse()?;
            json!(key.seal(&bytes("plaintext")?, &text("aad")?)?)
        }
        "open" => {
            let key = OpeningKey::from_pkcs8_base64(&text("privateKey")?)?;
            encoded(&key.open(&text("envelope")?, &text("aad")?)?)
        }
        _ => return Err(Refusal::Unknown),
    })
}
