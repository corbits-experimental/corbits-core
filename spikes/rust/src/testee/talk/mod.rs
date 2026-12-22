//! The conversations' stdio contract: a port opened on fresh stores, and
//! calls that may be held, fed, cancelled and answered out of turn.

mod faults;
mod node;
mod stores;

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::event::{IsoTime, FORMAT};
use crate::time::{instant_ms, iso_ms, system_clock, Clock};
use node::World;
use stores::Stores;

const PORTS: [&str; 6] = ["log-store", "lease", "inbox", "blobs", "crypto", "node"];
const OFFERS: [&str; 10] = [
    "another",
    "cancel",
    "held",
    "race",
    "raw-request",
    "fed-bytes",
    "timing",
    "node-ops",
    "clock",
    "faults",
];

/// How a call came out.
enum Outcome {
    Answer(Value),
    Refused(&'static str),
    Unsupported(String),
}

impl Outcome {
    fn reply(self) -> Value {
        match self {
            Outcome::Answer(answer) => json!({ "answer": answer }),
            Outcome::Refused(code) => json!({ "refused": { "code": code } }),
            Outcome::Unsupported(why) => json!({ "unsupported": why }),
        }
    }
}

fn encoded(bytes: &[u8]) -> Value {
    json!({ "base64": BASE64_STANDARD.encode(bytes) })
}

fn decoded(value: &Value) -> Result<Vec<u8>, String> {
    let text = value["base64"].as_str().ok_or("bytes are { base64 }")?;
    let bytes = BASE64_STANDARD.decode(text);
    bytes.map_err(|error| error.to_string())
}

/// A put's bytes in the pieces they come in, `None` where they end; the
/// sender gone before that is a stream that failed.
struct Pieces {
    coming: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    /// Called once the port asks for the first.
    reading: Option<Box<dyn FnOnce() + Send>>,
}

impl Pieces {
    fn of(bytes: &Value) -> Result<Self, String> {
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
    async fn next(&mut self) -> Result<Option<Vec<u8>>, ()> {
        if let Some(reading) = self.reading.take() {
            reading();
        }
        self.coming.recv().await.ok_or(())
    }
}

struct Call {
    stop: CancellationToken,
    feed: Option<mpsc::UnboundedSender<Option<Vec<u8>>>>,
}

type Output<W> = Arc<Mutex<W>>;

fn say(output: &Output<impl Write>, id: &Value, mut reply: Value) {
    reply["id"] = id.clone();
    let mut output = output.lock().expect("never poisoned");
    // A runner that has gone reads nothing more.
    let _ = writeln!(output, "{reply}").and_then(|()| output.flush());
}

struct Testee<W> {
    output: Output<W>,
    runtime: tokio::runtime::Runtime,
    open: Option<(String, Arc<World>)>,
    clock: Option<Arc<AtomicI64>>,
    calls: HashMap<u64, Call>,
}

impl<W: Write + Send + 'static> Testee<W> {
    fn open(&mut self, request: &Value) -> Result<(), String> {
        let port = request["port"].as_str().unwrap_or_default();
        if !PORTS.contains(&port) {
            return Err(format!("no port {port} here"));
        }
        let at = request["clock"].as_str().map(IsoTime::new).transpose();
        let at = at.map_err(|error| error.to_string())?;
        self.clock = at.map(|at| Arc::new(AtomicI64::new(instant_ms(&at))));
        let clock: Clock = match &self.clock {
            Some(ms) => {
                let ms = ms.clone();
                Arc::new(move || iso_ms(ms.load(Ordering::SeqCst)))
            }
            None => system_clock(),
        };
        let world = World::new(Stores::new(&clock), clock);
        self.open = Some((port.into(), Arc::new(world)));
        Ok(())
    }

    fn close(&mut self) {
        for (_, call) in self.calls.drain() {
            call.stop.cancel();
        }
        if let Some((_, world)) = self.open.take() {
            world.faults.let_all_go();
        }
    }

    fn call(&mut self, id: &Value, request: &Value) -> Result<(), String> {
        let (port, world) = self.open.clone().ok_or("no port is open")?;
        let operation = request["operation"].as_str().unwrap_or_default();
        let operation = match port.as_str() {
            "node" => operation.to_string(),
            port => format!("{port}.{operation}"),
        };
        let with = request.get("request").cloned().unwrap_or_else(|| json!({}));
        let stop = CancellationToken::new();
        if request["aborted"] == true {
            stop.cancel();
        }
        let mut feed = None;
        let pieces = if request["fed"] == true {
            let (sent, coming) = mpsc::unbounded_channel();
            feed = Some(sent);
            let (output, id) = (self.output.clone(), id.clone());
            let reading = move || say(&output, &id, json!({ "reading": true }));
            Some(Pieces {
                coming,
                reading: Some(Box::new(reading)),
            })
        } else {
            let bytes = request.get("bytes").filter(|bytes| !bytes.is_null());
            bytes.map(Pieces::of).transpose()?
        };
        let call = Call {
            stop: stop.clone(),
            feed,
        };
        self.calls.insert(id.as_u64().unwrap_or_default(), call);
        let (output, id) = (self.output.clone(), id.clone());
        let answered = move |outcome: Outcome| say(&output, &id, outcome.reply());
        if port == "node" && node::is_node_operation(&operation) {
            // A held call to the blobs, which are not async, holds its
            // thread.
            self.runtime.spawn_blocking(move || {
                let handle = tokio::runtime::Handle::current();
                answered(handle.block_on(world.call(&operation, with, &stop)));
            });
            return Ok(());
        }
        self.runtime.spawn(async move {
            answered(tokio::select! {
                biased;
                () = stop.cancelled() => Outcome::Refused("aborted"),
                outcome = world.stores.call(&operation, with, pieces) => outcome,
            });
        });
        Ok(())
    }

    fn feed(&self, request: &Value) -> Result<(), String> {
        let call = self
            .calls
            .get(&request["call"].as_u64().unwrap_or_default());
        let feed = call.and_then(|call| call.feed.as_ref());
        let feed = feed.ok_or("no call is fed under that id")?;
        if let Some(bytes) = request.get("bytes").filter(|bytes| !bytes.is_null()) {
            let _ = feed.send(Some(decoded(bytes)?));
        }
        if request["end"] == true {
            let _ = feed.send(None);
        }
        Ok(())
    }

    fn advance(&self, ms: u64) {
        match &self.clock {
            Some(clock) => {
                let ms = i64::try_from(ms).unwrap_or(i64::MAX);
                clock.fetch_add(ms, Ordering::SeqCst);
            }
            None => std::thread::sleep(Duration::from_millis(ms)),
        }
    }

    fn answer(&mut self, request: &Value) {
        let id = &request["id"];
        let mut ok = json!({});
        let done = match request["op"].as_str().unwrap_or_default() {
            "hello" => {
                ok = json!({
                    "format": FORMAT, "implementation": "rust-spike",
                    "ports": PORTS, "offers": OFFERS,
                });
                Ok(())
            }
            "open" => self.open(request),
            // Every handle is one more to the same stores.
            "another" => Ok(()),
            "call" => match self.call(id, request) {
                Ok(()) => return,
                Err(why) => Err(why),
            },
            "feed" => self.feed(request),
            "cancel" => {
                let call = request["call"].as_u64().unwrap_or_default();
                if let Some(call) = self.calls.get(&call) {
                    call.stop.cancel();
                }
                Ok(())
            }
            "advance" => {
                self.advance(request["ms"].as_u64().unwrap_or_default());
                Ok(())
            }
            "close" => {
                self.close();
                Ok(())
            }
            op => Err(format!("no op {op}")),
        };
        let reply = match done {
            Ok(()) => json!({ "ok": ok }),
            Err(why) => json!({ "error": why }),
        };
        say(&self.output, id, reply);
    }
}

pub fn serve_conversations(
    input: impl BufRead,
    output: impl Write + Send + 'static,
) -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_time()
        .build()?;
    let mut testee = Testee {
        output: Arc::new(Mutex::new(output)),
        runtime,
        open: None,
        clock: None,
        calls: HashMap::new(),
    };
    for line in input.lines() {
        let line = line?;
        if !line.trim().is_empty() {
            testee.answer(&serde_json::from_str(&line)?);
        }
    }
    testee.close();
    Ok(())
}
