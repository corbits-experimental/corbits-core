//! The stores and the crypto port, each operation by its name.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::{decoded, encoded, Outcome, Pieces};
use crate::blobs::store::{BlobStore, BlobWriter, Deleting, MemoryBlobs, PutError};
use crate::crypto::{self, CryptoError};
use crate::event::{Id, IsoTime, NewInput};
use crate::json::to_json;
use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use crate::ports::{
    parse_append, Inbox, Lease, NodeInbox, NodeLease, NodeLog, PortError, PullRequest,
};
use crate::time::Clock;
use crate::wire_shapes::{self as wire, closed, keys, lenient};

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

impl From<PutError> for Refusal {
    fn from(error: PutError) -> Self {
        Refusal::Code(match error {
            PutError::Size(_) => "blob-size",
            PutError::Closed(_) => "run-closed",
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
            Some(("blobs", op)) => self.blobs(op, with),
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
            "append" => to_json(&self.log.write(&parse_append(&with)?)),
            "read" => to_json(&self.log.page(&lenient(with, keys::READ)?)),
            "head" => to_json(&self.log.head(&run_of(&with)?).await?),
            "list-runs" => {
                let asked: wire::ListRunsRequest = lenient(with, keys::LIST_RUNS)?;
                to_json(&self.log.list_runs(asked).await?)
            }
            "delete" => to_json(&self.log.delete(&run_of(&with)?).await?),
            _ => return Err(Refusal::Unknown),
        })
    }

    async fn lease(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "acquire" => to_json(&self.lease.acquire(read(with)?).await?),
            "renew" => to_json(&self.lease.renew(read(with)?).await?),
            "release" => to_json(&self.lease.release(read(with)?).await?),
            "abandoned" => {
                let asked = lenient(with, keys::WAITING)?;
                to_json(&self.lease.abandoned(asked).await?)
            }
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
                let pushed = self
                    .inbox
                    .queue(&run_of(&with)?, input, not_before.as_ref());
                match pushed {
                    Ok(()) => json!({ "ok": true }),
                    Err(closed) => json!({ "ok": false, "error": closed.failure() }),
                }
            }
            "pull" => {
                let max_bytes: Option<u64> = field(&with, "maxBytes")?;
                let asked: PullRequest = read(with)?;
                to_json(&self.inbox.take(&asked, max_bytes).await)
            }
            "ack" => to_json(&self.inbox.ack(read(with)?).await?),
            "waiting" => {
                let asked = lenient(with, keys::WAITING)?;
                to_json(&self.inbox.waiting(asked).await?)
            }
            "listen" => to_json(&self.inbox.listen().await?),
            "delete" => to_json(&NodeInbox::delete(&*self.inbox, &run_of(&with)?).await?),
            "close" => to_json(&NodeInbox::close(&*self.inbox, &run_of(&with)?).await?),
            _ => return Err(Refusal::Unknown),
        })
    }

    async fn put(&self, mut with: Value, pieces: Option<Pieces>) -> Answered {
        let restored = with["stored"] == true;
        if let Some(with) = with.as_object_mut() {
            with.remove("stored");
        }
        let head: wire::PutBlobHead = closed(with)?;
        let mut writer = BlobWriter::new(head.size, restored);
        let mut pieces = pieces.ok_or("a put has bytes".to_string())?;
        loop {
            match pieces.next().await {
                Ok(Some(bytes)) => writer.write(&bytes),
                Ok(None) => break,
                Err(()) => return Err(Refusal::Code("port-error")),
            }
        }
        Ok(to_json(&self.blobs.commit(&head.run_id, writer)?))
    }

    fn blobs(&self, op: &str, with: Value) -> Answered {
        Ok(match op {
            "get" => {
                let asked: wire::GetBlobRequest = closed(with)?;
                let stored = asked.stored.is_some();
                let held = self
                    .blobs
                    .get(&asked.run_id, &asked.blob, asked.range, stored);
                held.map_or(
                    Value::Null,
                    |held| json!({ "size": held.size, "bytes": encoded(&held.bytes) }),
                )
            }
            "stat" => {
                let asked: wire::StatBlobsRequest = closed(with)?;
                let sizes = asked
                    .ids
                    .iter()
                    .map(|id| self.blobs.stat(&asked.run_id, id));
                sizes.map(|size| json!(size)).collect()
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
                to_json(&self.blobs.delete(&run_id, &which)?)
            }
            "close" => {
                let asked: wire::RunRequest = closed(with)?;
                to_json(&self.blobs.close(&asked.run_id)?)
            }
            _ => return Err(Refusal::Unknown),
        })
    }
}

fn crypto(op: &str, with: &Value) -> Answered {
    let text = |name: &str| -> Result<String, String> { field(with, name) };
    let bytes = |name: &str| decoded(&with[name]);
    Ok(match op {
        "generate-signing-key-pair" => to_json(&crypto::generate_signing_key_pair()?),
        "generate-sealing-key-pair" => to_json(&crypto::generate_sealing_key_pair()?),
        "sign" => encoded(&crypto::sign(&text("privateKey")?, &bytes("content")?)?),
        "verify" => {
            let (content, signature) = (bytes("content")?, bytes("signature")?);
            json!(crypto::verify(&text("publicKey")?, &content, &signature)?)
        }
        "seal" => {
            let plaintext = bytes("plaintext")?;
            json!(crypto::seal(
                &text("recipientPublicKey")?,
                &plaintext,
                &text("aad")?
            )?)
        }
        "open" => {
            let envelope = text("envelope")?;
            encoded(&crypto::open(
                &text("privateKey")?,
                &envelope,
                &text("aad")?,
            )?)
        }
        _ => return Err(Refusal::Unknown),
    })
}
