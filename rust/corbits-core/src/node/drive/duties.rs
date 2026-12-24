//! What a node owes its runs, done (§3.2, §3.3).

use std::collections::HashMap;
use std::future::Future;
use std::num::NonZeroU64;
use std::pin::Pin;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use super::{asked, unless_stopped, unput, Node, NodeError};
use crate::blobs::bytes::{hand_off, listing_bytes};
use crate::blobs::entries;
use crate::blobs::spilling::TakingBack;
use crate::blobs::store::{BlobStore, PutError};
use crate::event::{Id, InputId, IsoTime, NewInput};
use crate::node::duties::{node_duties, push_plan, NodeDuties, PushDuty, StartDuty};
use crate::node::start::StartResult;
use crate::ports::AckRequest;
use crate::readers::children_to_look_up;
use crate::state::RunState;
use crate::time::instant_ms;

/// The most queued inputs looked through for one already pushed.
const QUEUED_READ: NonZeroU64 = NonZeroU64::new(1_000).unwrap();

/// What a node did for a run.
#[derive(Clone, Debug, Default, PartialEq)]
#[non_exhaustive]
pub struct Served {
    /// What it owed the run.
    pub duties: NodeDuties,
    /// The children it could not start, and why, those of its children
    /// among them: too large, deleted, or naming bytes the run does not
    /// hold. No repeat starts them, and the run waits on each until it is
    /// cancelled or gives the child up.
    pub not_started: Vec<(Id, StartResult)>,
}

type Boxed<'a, T> = Pin<Box<dyn Future<Output = Result<T, NodeError>> + Send + 'a>>;

/// The first error of duties that do not wait on one another.
#[derive(Default)]
struct First(Option<NodeError>);

impl First {
    /// What `result` holds, its error kept when it is the first.
    fn keep<T>(&mut self, result: Result<T, NodeError>) -> Option<T> {
        result.map_err(|error| self.0.get_or_insert(error)).ok()
    }

    /// The error kept, or `value` when there is none.
    fn or<T>(self, value: T) -> Result<T, NodeError> {
        self.0.map_or(Ok(value), Err)
    }
}

impl Node {
    /// Does what the node owes for `run_id` and for every child it starts:
    /// starts its children, pushes the inputs it and its parent and children
    /// have for one another, and takes back an ended run's timers. Call it
    /// whenever a run's log gained events.
    ///
    /// Each duty may be done twice, and one that fails holds back no other
    /// but the pushes after it, which go out in order. `now` is for a node
    /// that keeps its own timers: without it a timer's input is pushed with
    /// when it is due.
    ///
    /// # Errors
    ///
    /// The first duty that failed, once the others were tried. A repeat does
    /// what is left.
    pub async fn serve_duties(
        &self,
        run_id: &Id,
        now: Option<&IsoTime>,
        stop: &CancellationToken,
    ) -> Result<Served, NodeError> {
        self.serve(run_id, now.and_then(instant_ms), stop).await
    }

    fn serve<'a>(
        &'a self,
        run_id: &'a Id,
        now: Option<i64>,
        stop: &'a CancellationToken,
    ) -> Boxed<'a, Served> {
        Box::pin(async move {
            let run = self.shared_state(run_id, stop).await?;
            let parent = run.parent_run_id();
            let mut states: HashMap<Id, Arc<RunState>> = HashMap::new();
            for id in children_to_look_up(&run).into_iter().chain(&parent) {
                states.insert(id.clone(), self.shared_state(id, stop).await?);
            }
            let duties = node_duties(&run, |id| states.get(id).map(|state| &**state))?;
            let starts = async {
                let mut failed = First::default();
                let mut not_started = Vec::new();
                for duty in &duties.start {
                    let served = self.start_child(duty, now, stop).await;
                    not_started.extend(failed.keep(served).into_iter().flatten());
                }
                failed.or(not_started)
            };
            let pushes = async {
                for duty in push_plan(duties.push.clone(), now).push {
                    self.push(duty, stop).await?;
                }
                Ok(())
            };
            let acks = async {
                let mut failed = First::default();
                for duty in &duties.ack {
                    let acked = self.ack(&duty.run_id, vec![duty.input_id.clone()], stop);
                    failed.keep(acked.await);
                }
                failed.or(())
            };
            // At once, so a child whose start hangs holds back no push.
            let (not_started, sent, taken) = tokio::join!(starts, pushes, acks);
            let not_started = not_started?;
            sent.and(taken)?;
            Ok(Served {
                duties,
                not_started,
            })
        })
    }

    /// Starts a child and does what is owed for it, and answers which runs
    /// can never start.
    async fn start_child(
        &self,
        duty: &StartDuty,
        now: Option<i64>,
        stop: &CancellationToken,
    ) -> Result<Vec<(Id, StartResult)>, NodeError> {
        let started = self.start_duty(duty, stop).await?;
        let mut not_started = self.serve(&duty.run_id, now, stop).await?.not_started;
        if !matches!(
            started,
            StartResult::Started | StartResult::Exists | StartResult::Busy
        ) {
            not_started.push((duty.run_id.clone(), started));
        }
        Ok(not_started)
    }

    async fn push(&self, duty: PushDuty, stop: &CancellationToken) -> Result<(), NodeError> {
        // The bytes an input names are copied into the run that takes it, so
        // a duty done before is seen first, not copied for again.
        let listed = listing_bytes(duty.input.as_value().clone());
        let copies = entries(&listed).iter().any(|e| e.media_type.is_some());
        if copies && !duty.replaces {
            let queued = self.queued(&duty.run_id, QUEUED_READ, stop).await?;
            let id = duty.input.input_id();
            if queued.iter().any(|held| held.input_id() == id) {
                return Ok(());
            }
        }
        let taking = self.blob_store().map(TakingBack::new);
        let run_id = duty.run_id.clone();
        let mut sent = false;
        let pushed = self.push_copied(duty, taking.as_ref(), &mut sent, stop);
        let pushed = pushed.await;
        // A push sent and not answered may be queued, and names its copies.
        let queued = matches!(pushed, Ok(true)) || (pushed.is_err() && sent);
        if let Some(taking) = taking.filter(|_| !queued) {
            let taken = unput(taking, &run_id, stop).await;
            if pushed.is_ok() {
                taken?;
            }
        }
        pushed.map(drop)
    }

    /// Whether the run took the input. A closed run takes nothing, and the
    /// duty ends with it.
    async fn push_copied(
        &self,
        duty: PushDuty,
        blobs: Option<&TakingBack<'_>>,
        sent: &mut bool,
        stop: &CancellationToken,
    ) -> Result<bool, NodeError> {
        let PushDuty {
            run_id,
            input,
            not_before,
            replaces,
        } = duty;
        let blobs = blobs.map(|blobs| blobs as &dyn BlobStore);
        let handing = hand_off(blobs, &run_id, input.as_value().clone());
        let handed = match unless_stopped(stop, handing).await? {
            Err(PutError::Closed(_)) => return Ok(false),
            handed => handed?,
        };
        let input = NewInput::new(handed).map_err(NodeError::Event)?;
        if replaces {
            self.ack(&run_id, vec![input.input_id().clone()], stop)
                .await?;
        }
        *sent = true;
        let pushed = asked(stop, self.inbox.push(&run_id, input, not_before)).await?;
        Ok(pushed.is_ok())
    }

    pub(super) async fn ack(
        &self,
        run_id: &Id,
        input_ids: Vec<InputId>,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let ack = AckRequest {
            run_id: run_id.clone(),
            input_ids,
        };
        asked(stop, self.inbox.ack(ack)).await
    }
}
