//! What a node owes its runs, done (§3.2, §3.3).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

use tokio_util::sync::CancellationToken;

use super::{asked, Done, Node, NodeError};
use crate::blobs::bytes::hand_off;
use crate::event::{Id, NewInput};
use crate::node::duties::{node_duties, push_plan, NodeDuties, PushDuty};
use crate::ports::AckRequest;
use crate::readers::children_to_look_up;
use crate::state::RunState;

type Boxed<'a, T> = Pin<Box<dyn Future<Output = Done<T>> + Send + 'a>>;

impl Node {
    /// Does what the node owes for `run_id` and for every child it starts.
    /// Each duty may be done twice. `now` is for a node that keeps its own
    /// timers: without it a timer's input is pushed with when it is due.
    pub fn serve_duties<'a>(
        &'a self,
        run_id: &'a Id,
        now: Option<i64>,
        stop: &'a CancellationToken,
    ) -> Boxed<'a, NodeDuties> {
        Box::pin(async move {
            let run = self.state(run_id, stop).await?;
            let parent = run.parent_run_id().and_then(|id| Id::new(id).ok());
            let mut states: HashMap<Id, RunState> = HashMap::new();
            for id in children_to_look_up(&run).into_iter().chain(&parent) {
                states.insert(id.clone(), self.state(id, stop).await?);
            }
            let duties = node_duties(&run, |id| states.get(id))?;
            for duty in &duties.start {
                self.start(duty, stop).await?;
                self.serve_duties(&duty.run_id, now, stop).await?;
            }
            for duty in push_plan(duties.push.clone(), now).push {
                self.push(duty, stop).await?;
            }
            for duty in &duties.ack {
                self.take_back(&duty.run_id, &duty.input_id, stop).await?;
            }
            Ok(duties)
        })
    }

    async fn push(&self, duty: PushDuty, stop: &CancellationToken) -> Done<()> {
        let PushDuty {
            run_id,
            input,
            not_before,
            replaces,
        } = duty;
        // A closed run takes nothing, and the duty ends with it.
        let given = input.as_value().clone();
        let Ok(handed) = hand_off(self.blobs.as_deref(), &run_id, given) else {
            return Ok(());
        };
        let input = NewInput::new(handed);
        let input = input.map_err(|error| NodeError::Invalid(error.to_string()))?;
        if replaces {
            self.take_back(&run_id, input.input_id(), stop).await?;
        }
        let _closed = asked(stop, self.inbox.push(&run_id, input, not_before)).await?;
        Ok(())
    }

    async fn take_back(&self, run_id: &Id, input_id: &str, stop: &CancellationToken) -> Done<()> {
        let input_id = crate::event::InputId::new(input_id);
        let ack = AckRequest {
            run_id: run_id.clone(),
            input_ids: input_id.into_iter().collect(),
        };
        asked(stop, self.inbox.ack(ack)).await
    }
}
