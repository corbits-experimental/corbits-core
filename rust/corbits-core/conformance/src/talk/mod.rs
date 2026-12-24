//! The conversations' stdio contract: a port opened on fresh stores, and
//! calls that may be held, fed, cancelled and answered out of turn.

mod faults;
mod node;
mod stores;
mod tools;

use std::collections::BTreeMap;
use std::future::Future;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use super::IMPLEMENTATION;
use corbits_core::event::{IsoTime, FORMAT};
use corbits_core::time::{instant_ms, iso_ms, system_clock, Clock};
use node::World;
use stores::Stores;

const PORTS: [&str; 7] = [
    "log-store",
    "lease",
    "inbox",
    "blobs",
    "crypto",
    "node",
    "tools",
];
const OFFERS: [&str; 16] = [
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
    "failing",
    "not-again",
    "saying-when",
    "pending",
    "bad-argument",
    "hanging",
];

/// How long the calls still open at the end may take to answer.
const PATIENCE: Duration = Duration::from_secs(1);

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

/// Answers `id` with what `work` comes to. A panic is a refusal no row
/// expects, so the row it is in fails: an `error` would only skip it, and no
/// reply would leave the runner waiting. Its message is on stderr.
async fn reply(
    output: Output<impl Write>,
    id: Value,
    work: impl Future<Output = Outcome> + Send + 'static,
) {
    let outcome = tokio::spawn(work).await;
    say(
        &output,
        &id,
        outcome.unwrap_or(Outcome::Refused("panic")).reply(),
    );
}

struct Testee<W> {
    output: Output<W>,
    runtime: tokio::runtime::Runtime,
    open: Option<(String, Arc<World>)>,
    clock: Option<Arc<AtomicI64>>,
    calls: BTreeMap<u64, Call>,
    /// The calls being answered.
    replies: JoinSet<()>,
}

impl<W: Write + Send + 'static> Testee<W> {
    fn open(&mut self, request: &Value) -> Result<(), String> {
        let port = request["port"].as_str().unwrap_or_default();
        if !PORTS.contains(&port) {
            return Err(format!("no port {port} here"));
        }
        self.close();
        let at = request["clock"].as_str().map(IsoTime::new).transpose();
        let at = at.map_err(|error| error.to_string())?;
        let at = at.and_then(|at| instant_ms(&at));
        self.clock = at.map(|at| Arc::new(AtomicI64::new(at)));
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
        for call in std::mem::take(&mut self.calls).into_values() {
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
        let of_node = port == "node" && node::is_node_operation(&operation);
        let of_tools = port == "tools";
        let work = async move {
            if of_tools {
                return tools::call(&operation, with, stop).await;
            }
            if of_node {
                return world.call(&operation, with, &stop).await;
            }
            tokio::select! {
                biased;
                () = stop.cancelled() => Outcome::Refused("aborted"),
                outcome = world.stores.call(&operation, with, pieces) => outcome,
            }
        };
        let work = reply(self.output.clone(), id.clone(), work);
        self.replies.spawn_on(work, self.runtime.handle());
        // Those that are done are kept no longer.
        while self.replies.try_join_next().is_some() {}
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
                    "format": FORMAT, "implementation": IMPLEMENTATION,
                    "ports": PORTS, "offers": OFFERS,
                });
                Ok(())
            }
            "open" => {
                if request["port"] == "tools" {
                    ok = json!({ "fixture": tools::fixture() });
                }
                self.open(request)
            }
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
                let ms = request["ms"].as_u64().ok_or("advance takes ms");
                ms.map(|ms| self.advance(ms)).map_err(Into::into)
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
        calls: BTreeMap::new(),
        replies: JoinSet::new(),
    };
    for line in input.lines() {
        let line = line?;
        if !line.trim().is_empty() {
            testee.answer(&serde_json::from_str(&line)?);
        }
    }
    testee.close();
    let Testee {
        runtime,
        mut replies,
        ..
    } = testee;
    runtime.block_on(async {
        let answered = async { while replies.join_next().await.is_some() {} };
        if tokio::time::timeout(PATIENCE, answered).await.is_err() {
            eprintln!("testee: {} calls never answered", replies.len());
        }
    });
    runtime.shutdown_timeout(PATIENCE);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Default)]
    struct Written(Arc<Mutex<Vec<u8>>>);

    impl Written {
        fn replies(&self) -> Vec<Value> {
            let written = self.0.lock().unwrap();
            let lines = written.split(|byte| *byte == b'\n');
            let lines = lines.filter(|line| !line.is_empty());
            lines
                .map(|line| serde_json::from_slice(line).unwrap())
                .collect()
        }
    }

    impl Write for Written {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().write(bytes)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_call_that_panics_is_answered_with_a_refusal() {
        let output = Written::default();
        let work = async { panic!("the library broke") };
        reply(Arc::new(Mutex::new(output.clone())), json!(7), work).await;
        let refused = json!({ "id": 7, "refused": { "code": "panic" } });
        assert_eq!(output.replies(), [refused]);
    }

    #[tokio::test]
    async fn a_wait_for_a_held_call_honours_its_cancel() {
        let clock = system_clock();
        let world = World::new(Stores::new(&clock), clock);
        let held = json!({ "call": "log-store.append" });
        let stop = CancellationToken::new();
        world.call("faults.hold", held.clone(), &stop).await;
        let cancel = async {
            tokio::task::yield_now().await;
            stop.cancel();
        };
        let reached = world.call("faults.reached", held, &stop);
        let both = async { tokio::join!(reached, cancel).0 };
        let outcome = tokio::time::timeout(PATIENCE, both).await;
        assert!(matches!(outcome, Ok(Outcome::Refused("aborted"))));
    }

    #[test]
    fn it_exits_at_the_end_of_its_input_with_a_call_held() {
        let requests = [
            json!({ "id": 1, "op": "open", "port": "inbox" }),
            json!({ "id": 2, "op": "call", "operation": "listen" }),
        ];
        let input = requests.map(|request| request.to_string()).join("\n");
        let output = Written::default();
        serve_conversations(input.as_bytes(), output.clone()).unwrap();
        let aborted = json!({ "id": 2, "refused": { "code": "aborted" } });
        assert!(output.replies().contains(&aborted));
    }

    #[tokio::test]
    async fn every_held_call_goes_at_the_end_one_held_over_too() {
        let clock = system_clock();
        let world = Arc::new(World::new(Stores::new(&clock), clock));
        let stop = CancellationToken::new();
        for nth in [1, 2] {
            let held = json!({ "call": "lease.release", "nth": nth });
            world.call("faults.hold", held, &stop).await;
        }
        let started = tokio::spawn({
            let world = world.clone();
            let trigger = json!({ "type": "manual", "payload": null });
            let duty = json!({ "runId": "run-1", "directorRef": "demo", "trigger": trigger });
            async move {
                let stop = CancellationToken::new();
                world.call("node.start", duty, &stop).await
            }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!started.is_finished(), "its release is held");
        world.faults.let_all_go();
        let outcome = tokio::time::timeout(PATIENCE, started).await;
        assert!(matches!(outcome, Ok(Ok(Outcome::Answer(_)))));
    }
}
