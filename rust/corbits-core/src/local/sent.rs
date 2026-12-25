//! The inputs sent and not yet heard of: an executor may refuse one after
//! its sender was told that it is queued.

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};

use super::drive::Inner;
use super::RuntimeError;
use crate::event::input::RefusedInput;
use crate::event::{Failure, Id, Input, InputId, Payload};
use crate::locks::lock;
use crate::ports::ReadRequest;

#[derive(Debug)]
enum Heard {
    Nothing,
    Taken,
    Refused(Failure),
}

/// One input sent.
#[derive(Debug)]
pub(super) struct Sent {
    pub run_id: Id,
    input_id: InputId,
    /// The gate it answers.
    gate_id: Option<String>,
    /// The head of the run's log when it was sent, which its record is after.
    after: u64,
    heard: Mutex<Heard>,
}

impl Sent {
    pub fn new(run_id: Id, input_id: InputId, gate_id: Option<String>, after: u64) -> Arc<Self> {
        Arc::new(Self {
            run_id,
            input_id,
            gate_id,
            after,
            heard: Mutex::new(Heard::Nothing),
        })
    }
}

/// The inputs sent through one [`Run`](super::Run), whose refusals it
/// answers with.
pub(super) struct Outbox {
    sent: Mutex<Vec<Arc<Sent>>>,
    /// The answers whose gates may be open still.
    answers: Mutex<Vec<Arc<Sent>>>,
    inner: Arc<Inner>,
}

impl Drop for Outbox {
    /// Nothing but its runs tells a front what became of what they sent, so
    /// it remembers that for no longer than they do.
    fn drop(&mut self) {
        if self.inner.is_front {
            for sent in &*lock(&self.sent) {
                self.inner.mailbox.take_back(sent);
            }
        }
    }
}

impl Outbox {
    pub fn new(inner: Arc<Inner>) -> Self {
        Self {
            sent: Mutex::default(),
            answers: Mutex::default(),
            inner,
        }
    }

    pub fn add(&self, sent: Arc<Sent>) {
        if sent.gate_id.is_some() {
            lock(&self.answers).push(sent.clone());
        }
        let mut all = lock(&self.sent);
        all.retain(|sent| !matches!(*lock(&sent.heard), Heard::Taken));
        all.push(sent);
    }

    pub fn take_back(&self, sent: &Arc<Sent>) {
        for all in [&self.sent, &self.answers] {
            lock(all).retain(|other| !Arc::ptr_eq(other, sent));
        }
    }

    /// The answers sent by now that were not refused: what
    /// [`were_cleared`](Self::were_cleared) is told of.
    pub fn answers(&self) -> Vec<Arc<Sent>> {
        let mut answers = lock(&self.answers);
        answers.retain(|sent| !matches!(*lock(&sent.heard), Heard::Refused(_)));
        answers.clone()
    }

    /// Whether an answer to this gate was sent, and the gate not yet seen
    /// closed.
    pub fn answered(&self, run_id: &Id, gate_id: &str) -> bool {
        let answers = self.answers();
        let mut to = answers.iter();
        to.any(|sent| sent.run_id == *run_id && sent.gate_id.as_deref() == Some(gate_id))
    }

    /// Forgets those of `answers` whose gates are open no more. They were
    /// sent before that was looked at: one sent later may be to a gate that
    /// opened since.
    pub fn were_cleared(&self, answers: &[Arc<Sent>], is_open: impl Fn(&Id, &str) -> bool) {
        let cleared = |sent: &Arc<Sent>| {
            let gate_id = sent.gate_id.as_deref().unwrap_or_default();
            answers.iter().any(|old| Arc::ptr_eq(old, sent)) && !is_open(&sent.run_id, gate_id)
        };
        lock(&self.answers).retain(|sent| !cleared(sent));
    }

    /// The runs some input to which is not heard of yet.
    pub fn unheard(&self) -> Vec<Id> {
        let all = lock(&self.sent);
        let unheard = all
            .iter()
            .filter(|sent| matches!(*lock(&sent.heard), Heard::Nothing));
        let mut runs: Vec<Id> = unheard.map(|sent| sent.run_id.clone()).collect();
        runs.dedup();
        runs
    }

    /// Why the first of them that was refused was. It is said once.
    pub fn refusal(&self) -> Option<Failure> {
        let mut all = lock(&self.sent);
        let refused = |sent: &Arc<Sent>| matches!(*lock(&sent.heard), Heard::Refused(_));
        let sent = all.iter().position(refused).map(|at| all.remove(at))?;
        let heard = lock(&sent.heard);
        match &*heard {
            Heard::Refused(why) => Some(why.clone()),
            Heard::Nothing | Heard::Taken => None,
        }
    }
}

/// Every input sent through a runtime that is not heard of yet, by run.
#[derive(Default)]
pub(super) struct Mailbox(Mutex<HashMap<Id, Vec<Arc<Sent>>>>);

impl Mailbox {
    pub fn add(&self, sent: Arc<Sent>) {
        let mut all = lock(&self.0);
        all.entry(sent.run_id.clone()).or_default().push(sent);
    }

    /// The input was not queued after all.
    pub fn take_back(&self, sent: &Arc<Sent>) {
        self.settle(&sent.run_id, |other| !Arc::ptr_eq(other, sent));
    }

    pub fn forget(&self, run_id: &Id) {
        lock(&self.0).remove(run_id);
    }

    /// Whether an input sent to a run is not heard of yet.
    pub fn awaits(&self, run_id: &Id) -> bool {
        lock(&self.0).contains_key(run_id)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        lock(&self.0).len()
    }

    fn settle(&self, run_id: &Id, keeps: impl FnMut(&Arc<Sent>) -> bool) {
        let mut all = lock(&self.0);
        if let Some(sent) = all.get_mut(run_id) {
            sent.retain(keeps);
            if sent.is_empty() {
                all.remove(run_id);
            }
        }
    }

    /// Reads what became of the inputs sent to a run, which another process
    /// may have taken.
    pub async fn collect(&self, inner: &Inner, run_id: &Id) -> Result<(), RuntimeError> {
        let after = {
            let all = lock(&self.0);
            let sent = all.get(run_id).into_iter().flatten();
            sent.map(|sent| sent.after).min()
        };
        let Some(after) = after else {
            return Ok(());
        };
        let read = ReadRequest::new(run_id.clone());
        let read = read.from_seq(NonZeroU64::MIN.saturating_add(after));
        let events = inner.stores.log.read(read).await?;
        let became = Became::of(events.iter().map(|event| &event.payload));
        self.hear(inner, run_id, &became);
        Ok(())
    }

    /// Notes what became of the inputs sent to a run, and tells of each that
    /// was refused.
    pub fn hear(&self, inner: &Inner, run_id: &Id, became: &Became) {
        self.settle(run_id, |sent| {
            let Some(refused) = became.0.get(&sent.input_id) else {
                return true;
            };
            let heard = match refused {
                Some(why) => {
                    // Before a caller can see it, who may ask what was told.
                    inner.tell(Some(run_id), &RuntimeError::Refused(why.clone()));
                    Heard::Refused(why.clone())
                }
                None => Heard::Taken,
            };
            *lock(&sent.heard) = heard;
            false
        });
    }
}

/// What a run's log says became of its inputs: taken, or why not.
pub(super) struct Became(HashMap<InputId, Option<Failure>>);

impl Became {
    pub fn of<'a>(payloads: impl Iterator<Item = &'a Payload>) -> Self {
        let became = payloads.filter_map(|payload| match payload {
            Payload::Input(Input::Refused(why)) => Some((why.input_id.clone(), Some(refusal(why)))),
            payload => Some((payload.input_id()?.clone(), None)),
        });
        Self(became.collect())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

fn refusal(why: &RefusedInput) -> Failure {
    Failure {
        rule: why.rule.clone(),
        ..Failure::new(&why.code, why.message.clone())
    }
}
