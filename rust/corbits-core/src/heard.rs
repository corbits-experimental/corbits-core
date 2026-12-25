//! What a log tells those who listen when something is appended to it.

use std::panic::{catch_unwind, AssertUnwindSafe};

use crate::event::{Decision, Event, Failure, NewEvent, Payload};
use crate::executor::guard::words;
use crate::parked::parked;
use crate::ports::AppendRequest;

/// Told each event this process writes.
pub(crate) type OnEvent = dyn Fn(&Event) + Send + Sync;

/// The kernel's decisions among these.
pub(crate) fn decisions(events: &[NewEvent]) -> impl Iterator<Item = &Decision> {
    events.iter().filter_map(|event| match &event.payload {
        Payload::Decision(decision) => Some(decision),
        _ => None,
    })
}

/// What there is to tell of an append once it is written, read off the
/// request before the store takes it.
pub(crate) struct Heard {
    /// None unless someone listens to them.
    pub events: Vec<Event>,
    /// It parks the run: why, and how it is freed.
    pub parked: Option<Failure>,
    /// It fails the run: why.
    pub failed: Option<Failure>,
}

impl Heard {
    pub fn of(req: &AppendRequest, listens: bool) -> Self {
        let numbered = req.expected_seq.filter(|_| listens).into_iter();
        let numbered = numbered.flat_map(|after| (after + 1..).zip(&req.events));
        Self {
            events: numbered
                .map(|(seq, event)| Event {
                    seq,
                    event: event.clone(),
                })
                .collect(),
            parked: parked(decisions(&req.events)),
            failed: decisions(&req.events).find_map(|decision| match decision {
                Decision::RunFailed(run) => Some(run.error.clone()),
                _ => None,
            }),
        }
    }

    /// Tells of each event, and answers what a listener that panicked said.
    /// It is told no more of this append.
    pub fn tell(&self, hear: Option<&OnEvent>) -> Option<String> {
        let hear = hear?;
        let told = catch_unwind(AssertUnwindSafe(|| self.events.iter().for_each(hear)));
        told.err().map(|panic| words(&*panic).to_owned())
    }
}
