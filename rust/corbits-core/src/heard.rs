//! What a log tells those who listen when something is appended to it.

use std::panic::{catch_unwind, AssertUnwindSafe};
#[cfg(feature = "http")]
use std::sync::Arc;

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

/// What `on_event` did, for whoever hears of a worker's problems.
#[cfg(feature = "http")]
#[derive(Clone, Debug, thiserror::Error)]
#[error("on_event panicked: {0}")]
pub(crate) struct Panicked(pub String);

/// The log of an executor over HTTP, which tells whoever runs it of what is
/// written: as it is, so once, whoever goes on with the run.
#[cfg(feature = "http")]
pub(crate) struct ToldLog<F> {
    pub log: Arc<dyn crate::ports::LogStore>,
    pub on_event: Option<Arc<OnEvent>>,
    pub on_problem: F,
}

#[cfg(feature = "http")]
#[crate::async_trait]
impl<F> crate::ports::LogStore for ToldLog<F>
where
    F: Fn(&crate::Id, &(dyn std::error::Error + 'static)) + Send + Sync,
{
    async fn append(
        &self,
        req: AppendRequest,
    ) -> crate::ports::PortCall<crate::ports::AppendResult> {
        let run_id = req.run_id.clone();
        let heard = Heard::of(&req, self.on_event.is_some());
        let appended = self.log.append(req).await?;
        if !matches!(appended, crate::ports::AppendResult::Ok { .. }) {
            return Ok(appended);
        }
        if let Some(why) = heard.tell(self.on_event.as_deref()) {
            (self.on_problem)(&run_id, &Panicked(why));
        }
        if let Some(why) = heard.parked {
            (self.on_problem)(&run_id, &crate::worker::RunParked(why));
        }
        if let Some(why) = heard.failed {
            // The step is known from what came before, which a hub that does
            // not answer keeps to itself.
            let log = self
                .log
                .read(crate::ports::ReadRequest::new(run_id.clone()));
            let failed = crate::FailedAt::of(&log.await.unwrap_or_default(), &why);
            (self.on_problem)(&run_id, &failed);
        }
        Ok(appended)
    }

    async fn read(&self, req: crate::ports::ReadRequest) -> crate::ports::PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}
