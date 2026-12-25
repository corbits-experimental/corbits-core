//! How a call came out, and the bytes a call hands over and gives back.

use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::{json, Value};
use tokio::sync::mpsc;

/// How a call came out.
pub enum Outcome {
    Answer(Value),
    Refused(&'static str),
    Unsupported(String),
}

impl Outcome {
    pub fn reply(self) -> Value {
        match self {
            Outcome::Answer(answer) => json!({ "answer": answer }),
            Outcome::Refused(code) => json!({ "refused": { "code": code } }),
            Outcome::Unsupported(why) => json!({ "unsupported": why }),
        }
    }
}

pub fn encoded(bytes: &[u8]) -> Value {
    json!({ "base64": BASE64_STANDARD.encode(bytes) })
}

pub fn decoded(value: &Value) -> Result<Vec<u8>, String> {
    let text = value["base64"].as_str().ok_or("bytes are { base64 }")?;
    let bytes = BASE64_STANDARD.decode(text);
    bytes.map_err(|error| error.to_string())
}

/// A put's bytes in the pieces they come in, `None` where they end; the
/// sender gone before that is a stream that failed.
pub struct Pieces {
    pub coming: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    /// Called once the port asks for the first.
    pub reading: Option<Box<dyn FnOnce() + Send>>,
}

impl Pieces {
    pub fn of(bytes: &Value) -> Result<Self, String> {
        let (sent, coming) = mpsc::unbounded_channel();
        let chunks = bytes["chunks"].as_array();
        for chunk in chunks.map_or(std::slice::from_ref(bytes), Vec::as_slice) {
            let _ = sent.send(Some(decoded(chunk)?));
        }
        if bytes["end"] != "error" {
            let _ = sent.send(None);
        }
        Ok(Self {
            coming,
            reading: None,
        })
    }

    /// The next piece, `Ok(None)` at the end, and `Err` for a failed stream.
    pub async fn next(&mut self) -> Result<Option<Vec<u8>>, ()> {
        if let Some(reading) = self.reading.take() {
            reading();
        }
        self.coming.recv().await.ok_or(())
    }
}
