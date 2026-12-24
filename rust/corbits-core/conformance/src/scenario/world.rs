//! What a scenario's world holds while its executors run: the calls made
//! of it, in order, and what they broke.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use corbits_core::child::is_unrecorded;
use corbits_core::event::{Event, NewInput};
use corbits_core::ports::AppendRequest;
use corbits_core::state::{reduce, RunState};
use corbits_core::workflow::went_on_under;

/// How long executors may take to rest, or a run to return, before the
/// world gives up on them: they wait on something it will never do.
pub(super) const PATIENCE: Duration = Duration::from_secs(10);
/// Polls of the runtime with nothing new that make a rest.
const QUIET: u32 = 8;

/// How one call of an intent is answered.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CallScript {
    pub answer: Option<Value>,
    /// Answered by a step, not at the next rest.
    #[serde(default)]
    pub held: bool,
    /// Not stopped by its signal.
    #[serde(default)]
    pub deaf: bool,
    /// Bytes it reads before it answers.
    pub reads: Option<Reads>,
    pub throws: Option<String>,
    #[serde(default)]
    pub hang: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub(super) struct Reads {
    pub blob: String,
}

/// A driven call as the scenario observes it.
pub(super) struct CallRecord {
    pub executor: String,
    pub port: String,
    pub op: String,
    pub intent_id: String,
    pub input: Value,
    pub context: Value,
    pub aborted: bool,
    pub done: bool,
    /// Answered at the next rest; otherwise by a step, or never.
    pub auto: bool,
    pub deliver: Option<oneshot::Sender<()>>,
}

impl CallRecord {
    pub fn json(&self) -> Value {
        json!({
            "executor": self.executor, "port": self.port, "op": self.op,
            "intentId": self.intent_id, "input": self.input, "context": self.context,
            "aborted": self.aborted,
        })
    }
}

/// The log as its appends were answered, which says what may follow them.
#[derive(Default)]
pub(super) struct Ledger {
    pub starting: bool,
    state: RunState,
    stored: HashSet<String>,
    intents: HashMap<String, u64>,
    inputs: HashSet<String>,
    fenced: HashSet<u64>,
    granted: HashMap<String, u64>,
    pushed: HashMap<String, NewInput>,
}

#[derive(Default)]
pub(super) struct Book {
    pub calls: Vec<CallRecord>,
    pub scripts: HashMap<String, VecDeque<CallScript>>,
    pub releases: Vec<Value>,
    /// What executors did at their ports, in order.
    pub order: Vec<String>,
    pub problems: Vec<String>,
    pub ledger: Ledger,
}

impl Book {
    pub fn seq_of(&self, intent_id: &str) -> Option<u64> {
        self.ledger.intents.get(intent_id).copied()
    }

    pub fn grant(&mut self, executor: &str, lease: u64) {
        self.ledger.granted.insert(executor.into(), lease);
    }

    pub fn push(&mut self, input: &NewInput) {
        let id = input.input_id().to_string();
        self.ledger.pushed.insert(id, input.clone());
    }

    pub fn appending(&mut self, req: &AppendRequest) {
        let (count, lease) = (req.events.len(), req.lease);
        if self.ledger.starting || count == 0 || self.ledger.fenced.contains(&lease) {
            return;
        }
        self.problems.push(format!(
            "an append of {count} under lease {lease} before its fence was answered ok"
        ));
    }

    pub fn appended(&mut self, req: AppendRequest, head: u64) {
        self.ledger.fenced.insert(req.lease);
        let first = head + 1 - req.events.len() as u64;
        if !self.ledger.starting {
            self.order.push(match req.events.len() {
                0 => "fence".into(),
                1 => format!("log {first}"),
                _ => format!("log {first}-{head}"),
            });
        }
        for (seq, event) in (first..).zip(req.events) {
            let event = Event { seq, event };
            self.ledger.stored.insert(event.id.to_string());
            if let Some(input_id) = event.payload.input_id() {
                self.ledger.inputs.insert(input_id.to_string());
            }
            if let corbits_core::event::Payload::Intent(intent) = &event.payload {
                let id = intent.intent_id.to_string();
                self.ledger.intents.insert(id, seq);
            }
            reduce(&mut self.ledger.state, &event);
        }
    }

    pub fn calling(&mut self, executor: &str, intent_id: &str, made: &str) {
        if self.seq_of(intent_id).is_none() {
            let problem = format!("{made} before its intent's append was answered ok");
            self.problems.push(problem);
        }
        let lease = self.ledger.granted.get(executor);
        if !lease.is_some_and(|lease| self.ledger.fenced.contains(lease)) {
            let problem = format!("{made} before its fence was answered ok");
            self.problems.push(problem);
        }
    }

    pub fn deciding(&mut self, event: Option<&Event>, which: &str) {
        let stored = event.filter(|event| self.ledger.stored.contains(event.id.as_str()));
        if let Some(event) = stored {
            let problem = format!("{which} on {}, a cause the log already holds", event.id);
            self.problems.push(problem);
        }
    }

    pub fn acking(&mut self, input_id: &str) {
        let Ledger {
            state,
            inputs,
            pushed,
            ..
        } = &self.ledger;
        let input = pushed.get(input_id);
        let unrecorded = input.is_some_and(|input| is_unrecorded(state, input));
        if !inputs.contains(input_id) && !unrecorded {
            let problem = format!("an ack of {input_id} before the log held it");
            self.problems.push(problem);
        }
    }

    pub fn resolving(&mut self, executor: &str, hash: Option<&str>) {
        let status = &self.ledger.state.status;
        let held = (status.director_hash.as_deref()).or(status.start_hash.as_deref());
        // A parked run's is resolved under the hash it last went on under too.
        let is_back = hash.is_some() && hash == went_on_under(&self.ledger.state);
        if hash != held && !is_back {
            let problem = format!(
                "{executor} resolved the director under {}, not {}",
                hash.unwrap_or("no hash"),
                held.unwrap_or("none")
            );
            self.problems.push(problem);
        }
    }
}

/// What the world counts besides: store calls in flight, and anything
/// settled or made, which moves an executor on.
#[derive(Default)]
pub(super) struct World {
    activity: AtomicU64,
    busy: AtomicU64,
    book: Mutex<Book>,
}

/// A store call in flight, until it is dropped.
pub(super) struct Busy<'a>(&'a World);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.busy.fetch_sub(1, Ordering::SeqCst);
        self.0.moved();
    }
}

impl World {
    pub fn book(&self) -> MutexGuard<'_, Book> {
        self.book.lock().expect("nothing panics holding the book")
    }

    pub fn moved(&self) {
        self.activity.fetch_add(1, Ordering::SeqCst);
    }

    pub fn busy(&self) -> Busy<'_> {
        self.busy.fetch_add(1, Ordering::SeqCst);
        Busy(self)
    }

    /// Resolves once nothing moved and no store call was in flight over
    /// `QUIET` polls of the runtime.
    async fn rest(&self) -> Result<(), String> {
        // Of the machine's time: the runtime's may be stopped.
        let deadline = std::time::Instant::now() + PATIENCE;
        let (mut seen, mut quiet) = (u64::MAX, 0);
        while quiet < QUIET {
            if std::time::Instant::now() >= deadline {
                return Err("the executor never rested".into());
            }
            tokio::task::yield_now().await;
            let activity = self.activity.load(Ordering::SeqCst);
            let still = self.busy.load(Ordering::SeqCst) == 0 && activity == seen;
            quiet = if still { quiet + 1 } else { 0 };
            seen = activity;
        }
        Ok(())
    }

    /// Rests, then answers each call due an answer at a rest, by the log
    /// order of their intents, resting after each.
    pub async fn settle(&self) -> Result<(), String> {
        loop {
            self.rest().await?;
            let mut book = self.book();
            let due = (0..book.calls.len()).filter(|i| {
                let call = &book.calls[*i];
                call.auto && !call.done && call.deliver.is_some()
            });
            let first = due.min_by_key(|i| book.seq_of(&book.calls[*i].intent_id));
            let Some(first) = first else {
                return Ok(());
            };
            deliver(&mut book.calls[first]);
            drop(book);
            self.moved();
        }
    }

    /// The step `{ answer }`: the earliest held call of `intent_id`.
    pub fn answer(&self, intent_id: &str) {
        let mut book = self.book();
        let held = (book.calls.iter_mut()).find(|call| {
            call.intent_id == intent_id && !call.done && !call.auto && call.deliver.is_some()
        });
        match held {
            Some(call) => deliver(call),
            None => {
                let problem = format!("no held call of {intent_id} to answer");
                book.problems.push(problem);
            }
        }
        drop(book);
        self.moved();
    }
}

fn deliver(call: &mut CallRecord) {
    if let Some(deliver) = call.deliver.take() {
        // A receiver gone is a call its executor dropped.
        let _ = deliver.send(());
    }
}
