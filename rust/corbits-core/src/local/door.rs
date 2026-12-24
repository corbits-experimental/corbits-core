//! What stands between a runtime's log store and those who write to it:
//! its executor and its node.

use std::sync::{Arc, Weak};

use super::drive::{Because, Inner};
use super::sent::Became;
use super::RuntimeError;
use crate::blobs::spilling::SpillingLog;
use crate::child::timer_input;
use crate::event::{Decision, Event, Id, InputId};
use crate::heard::{decisions, Heard};
use crate::ports::{
    async_trait, AckRequest, AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog,
    PortCall, ReadRequest, RunsPage,
};

/// Whether a node owes something for it.
fn creates_a_duty(decision: &Decision) -> bool {
    let owes = matches!(
        decision,
        Decision::TimerSet(_)
            | Decision::ChildSpawned(_)
            | Decision::ChildCancelRequested(_)
            | Decision::MessageSent(_)
    );
    owes || decision.is_terminal()
}

/// The log as an executor writes to it. Large values leave it, and what an
/// append makes the node owe is done before it is answered: a timer runs
/// and a child starts while the run still has calls under way. So are the
/// senders of the inputs it records told.
pub(super) struct ExecutorsLog {
    pub log: SpillingLog<Arc<dyn NodeLog>>,
    pub inner: Weak<Inner>,
}

impl ExecutorsLog {
    async fn serve(
        inner: &Arc<Inner>,
        run_id: &Id,
        cleared: Vec<InputId>,
        owes: bool,
    ) -> Result<(), RuntimeError> {
        // First, so a timer set again in the same batch is not taken back.
        if !cleared.is_empty() {
            let ack = AckRequest::new(run_id.clone(), cleared);
            inner.stores.inbox.ack(ack).await?;
        }
        if owes {
            inner.serve(run_id).await?;
        }
        Ok(())
    }
}

#[async_trait]
impl LogStore for ExecutorsLog {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let run_id = req.run_id.clone();
        let owes = decisions(&req.events).any(creates_a_duty);
        let cleared = decisions(&req.events).filter_map(|decision| match decision {
            Decision::TimerCleared(timer) => Some(timer_input(&timer.timer_id).input_id().clone()),
            _ => None,
        });
        let cleared: Vec<InputId> = cleared.collect();
        let heard = Heard::of(
            &req,
            self.inner.upgrade().is_some_and(|i| i.on_event.is_some()),
        );
        let became = Became::of(req.events.iter().map(|event| &event.payload));
        let mut appended = self.log.append(req).await?;
        let Some(inner) = self.inner.upgrade() else {
            return Ok(appended);
        };
        if let AppendResult::Ok { owed, .. } = &mut appended {
            inner.heard(&run_id, heard).await;
            if !became.is_empty() && inner.mailbox.awaits(&run_id) {
                // Now, not when the run rests: it may be in a long call.
                inner.mailbox.hear(&inner, &run_id, &became);
            }
            if Self::serve(&inner, &run_id, cleared, owes).await.is_err() {
                *owed = true;
                inner.go_on(&run_id, Because::Owed);
            }
            // At each append, and not once the run rests: a gate may open, or
            // the run end, while a call of it goes on for long.
            inner.moved(&run_id);
        }
        Ok(appended)
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

/// The log as the node writes to it. Once the node took something of a run
/// away, or may have though the store failed, nothing of the run stays in
/// memory.
pub(super) struct NodesLog {
    pub log: Arc<dyn NodeLog>,
    pub inner: Weak<Inner>,
}

impl NodesLog {
    fn forget(&self, run_id: &Id) {
        if let Some(inner) = self.inner.upgrade() {
            inner.forget(run_id);
        }
    }
}

#[async_trait]
impl LogStore for NodesLog {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let run_id = req.run_id.clone();
        let erases = |decision: &Decision| matches!(decision, Decision::ValuesErased(_));
        let erases = decisions(&req.events).any(erases);
        let inner = self.inner.upgrade();
        let heard = Heard::of(&req, inner.as_ref().is_some_and(|i| i.on_event.is_some()));
        let appended = self.log.append(req).await;
        if erases {
            self.forget(&run_id);
        }
        if let (Some(inner), Ok(AppendResult::Ok { .. })) = (inner, &appended) {
            inner.heard(&run_id, heard).await;
            inner.moved(&run_id);
        }
        appended
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

#[async_trait]
impl NodeLog for NodesLog {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.log.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        let deleted = self.log.delete(run_id).await;
        self.forget(run_id);
        deleted
    }
}
