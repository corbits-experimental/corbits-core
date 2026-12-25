//! What the function asks for, noted while it is polled: the side of a
//! replay that every [`Step`](super::Step) of the function holds.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll};

use super::carried::Carried;
use super::gave::Gave;
use super::ids::Ids;
use super::known::Records;
use super::record::Record;
use super::refused::refused;
use super::spot::{is_run_here, locked, Awaited, Caller};
use crate::event::shapes::InferenceSourceRef;
use crate::event::{Failure, Id};

/// Something the function asked for. It has an id once the function has come
/// to wait with it still wanted; one let go before that is recorded nowhere.
struct Op {
    name: String,
    record: Arc<Record>,
    id: Option<Id>,
    answer: Option<Gave>,
    /// It was given its answer, whether or not it was looked at.
    is_over: bool,
    is_dropped: bool,
    /// The log's step has an undo.
    has_undo: bool,
    caller: Option<Caller>,
}

/// How a step with an id stands.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Stand {
    /// The function never came to it.
    Unknown,
    Waited,
    LetGo,
}

#[derive(Default)]
struct Asked {
    ops: Vec<Op>,
    ids: Ids,
    /// What the run's log holds of each step, while the function is run again
    /// up to where it was: from there on it asks for no step of the log's.
    log: Option<Arc<Records>>,
    /// How many wait for their answer.
    waiting: usize,
    /// What the function did since it last waited.
    began: Vec<usize>,
    let_go: Vec<usize>,
    /// The function is being dropped, and code that runs by that begins no
    /// step.
    is_closing: bool,
}

/// What a flow and whoever replays it share.
#[derive(Clone)]
pub(super) struct Host {
    /// Locked for no longer than a call here takes, and never as code of the
    /// function's runs.
    asked: Arc<Mutex<Asked>>,
    awaited: Arc<Awaited>,
    about: Arc<About>,
}

/// What a step is made with that the function does not say.
pub(super) struct About {
    pub run_id: String,
    pub carried: Arc<Carried>,
}

const ELSEWHERE: &str = "a step is awaited outside of its workflow, such as in a task of tokio's: the run knows nothing of it there. Await it in the workflow's own function, with `first`, `at_most` or `join!` for several at once";

impl Host {
    pub fn new(about: About, log: Arc<Records>) -> Self {
        let asked = Asked {
            log: Some(log),
            ..Asked::default()
        };
        Self {
            asked: Arc::new(Mutex::new(asked)),
            awaited: Arc::default(),
            about: Arc::new(about),
        }
    }

    fn asked(&self) -> MutexGuard<'_, Asked> {
        locked(&self.asked)
    }

    pub fn awaited(&self) -> &Arc<Awaited> {
        &self.awaited
    }

    pub fn is(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.asked, &other.asked)
    }

    // --- what a step does

    pub fn run_id(&self) -> &str {
        &self.about.run_id
    }

    pub fn source(&self) -> InferenceSourceRef {
        self.about.carried.parts.source.clone()
    }

    pub fn child_hash(&self, director: &str) -> Option<String> {
        let mut children = self.about.carried.parts.children.iter();
        let held = children.find(|held| held.director_ref() == director)?;
        Some(held.hash().to_string()).filter(|hash| !hash.is_empty())
    }

    /// What the workflow, and the run as it declares it, has.
    pub fn carried(&self) -> &Carried {
        &self.about.carried
    }

    /// Whether the step can be begun, or is the log's: that goes on by the
    /// log, whatever this code has.
    pub fn check_carried(&self, name: &str, record: &Record) -> Result<(), Failure> {
        let lack = self.carried().check_asked(record);
        lack.or_else(|why| {
            let is_held = self.held(name).is_some_and(|held| {
                // Nothing is locked: they may be large.
                self.carried().is_held_as(&held, record)
            });
            if is_held {
                Ok(())
            } else {
                Err(why)
            }
        })
    }

    /// The log's step under the id this one would have, were the function to
    /// wait here.
    fn held(&self, name: &str) -> Option<Arc<Record>> {
        let mut asked = self.asked();
        let log = asked.log.clone()?;
        let id = asked.next_id(name);
        log.get(&id)?.clone()
    }

    /// # Panics
    ///
    /// Where the function is not what is being run, as in a task it spawned.
    pub fn begin(&self, name: String, record: Record) -> usize {
        assert!(is_run_here(&self.awaited), "{ELSEWHERE}");
        let mut asked = self.asked();
        let op = asked.ops.len();
        let is_dropped = asked.is_closing;
        if !is_dropped {
            asked.waiting += 1;
            asked.began.push(op);
        }
        asked.ops.push(Op {
            name,
            record: Arc::new(record),
            id: None,
            answer: None,
            is_over: false,
            is_dropped,
            has_undo: false,
            caller: None,
        });
        op
    }

    /// # Panics
    ///
    /// As [`begin`](Self::begin).
    pub fn poll(&self, op: usize, cx: &Context<'_>) -> Poll<Gave> {
        assert!(is_run_here(&self.awaited), "{ELSEWHERE}");
        let caller = Caller::of(cx);
        // A waker of somebody else's may come back here as it is dropped.
        let (answer, _before) = {
            let mut asked = self.asked();
            let op = &mut asked.ops[op];
            (op.answer.take(), op.caller.replace(caller))
        };
        answer.map_or(Poll::Pending, Poll::Ready)
    }

    /// The step's id, once it has one.
    pub fn id(&self, op: usize) -> Option<Id> {
        self.asked().ops[op].id.clone()
    }

    /// The step's id, once it has one, or else its name.
    pub fn name(&self, op: usize) -> String {
        let asked = self.asked();
        let op = &asked.ops[op];
        let id = op.id.as_ref();
        id.map_or_else(|| op.name.clone(), Id::to_string)
    }

    /// Whether the undo of this step may be awaited: the function began it,
    /// and waits for it no more. It is judged by what the function has done,
    /// and so the same way whenever it is run again.
    pub fn check_undoing(&self, step: &str) -> Result<(), Failure> {
        let asked = self.asked();
        let why = match asked.of(step) {
            None => "is no step this function began",
            Some(op) if !op.is_dropped && !op.is_over => {
                "is still waited for: await or drop it before its undo"
            }
            Some(op) if !op.has_undo => {
                "has no undo: give it one with .undo(..) before it is awaited"
            }
            Some(_) => return Ok(()),
        };
        Err(refused(format!("{step:?} {why}")))
    }

    pub fn let_go(&self, op: usize) {
        // One dropped elsewhere, as in a task it was handed to, is not let go.
        if !is_run_here(&self.awaited) {
            return;
        }
        let mut asked = self.asked();
        let asked = &mut *asked;
        let one = &mut asked.ops[op];
        if one.is_dropped {
            return;
        }
        one.is_dropped = true;
        if !one.is_over {
            asked.waiting -= 1;
        }
        if one.id.is_some() {
            asked.let_go.push(op);
        } else {
            asked.ids.let_go(&one.name, op);
        }
    }

    // --- what whoever replays it does

    /// Whether the function waits for a step, and by a waker of its own.
    pub fn waits(&self) -> (bool, bool) {
        let is_nested = self.awaited.is_nested.load(Ordering::Relaxed);
        (self.asked().waiting > 0, is_nested)
    }

    /// The steps the function let go of since it last waited, in the order
    /// begun.
    pub fn take_let_go(&self) -> Vec<Id> {
        let mut asked = self.asked();
        let mut let_go = std::mem::take(&mut asked.let_go);
        let_go.sort_unstable();
        let ids = let_go.iter().filter_map(|op| asked.ops[*op].id.clone());
        ids.collect()
    }

    /// The steps the function began since it last waited and still wants,
    /// each now with its id.
    pub fn take_began(&self) -> Vec<(Id, Arc<Record>)> {
        let mut asked = self.asked();
        let began = std::mem::take(&mut asked.began);
        let mut named = Vec::with_capacity(began.len());
        for op in began {
            if !asked.ops[op].is_dropped {
                named.push(asked.name(op));
            }
        }
        named
    }

    /// The log's step has an undo.
    pub fn has_undo(&self, step: &Id) {
        let mut asked = self.asked();
        if let Some(op) = asked.ids.at(step) {
            asked.ops[op].has_undo = true;
        }
    }

    pub fn stand(&self, step: &Id) -> Stand {
        let asked = self.asked();
        match asked.of(step) {
            None => Stand::Unknown,
            Some(op) if op.is_dropped => Stand::LetGo,
            Some(_) => Stand::Waited,
        }
    }

    /// Hands a step its answer, and gives who is to be woken for it.
    pub fn hand(&self, step: &Id, gave: Gave) -> Option<Caller> {
        let mut asked = self.asked();
        let asked = &mut *asked;
        let op = &mut asked.ops[asked.ids.at(step)?];
        op.answer = Some(gave);
        op.is_over = true;
        asked.waiting -= 1;
        op.caller.take()
    }

    /// The function stands where it stood, and what it asks for is new.
    pub fn is_past_log(&self) {
        self.asked().log = None;
    }

    /// The function is over, and what is left of it is about to be dropped.
    pub fn closing(&self) {
        self.asked().is_closing = true;
    }
}

impl Asked {
    fn of(&self, step: &str) -> Option<&Op> {
        self.ids.at(step).map(|op| &self.ops[op])
    }

    /// Gives a step its id.
    fn name(&mut self, op: usize) -> (Id, Arc<Record>) {
        let one = &mut self.ops[op];
        let id = self.ids.give(&one.name, op);
        one.id = Some(id.clone());
        (id, one.record.clone())
    }

    /// The id a step of this name would have, were the function to wait here:
    /// those it began since it last waited, and still wants, come first.
    fn next_id(&mut self, name: &str) -> Id {
        let from = self.ids.counted_until();
        let new = self.began.partition_point(|op| *op < from);
        for op in &self.began[new..] {
            let one = &self.ops[*op];
            let is_wanted = !one.is_dropped;
            self.ids.count(is_wanted.then_some(&*one.name), *op);
        }
        self.ids.next(name)
    }
}
