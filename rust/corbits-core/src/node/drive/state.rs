//! A run's state as a node reads it.

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::sync::Arc;

use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{asked, Node, NodeError};
use crate::blobs::spill::{fill, stored_values, AbsentValue, Erased};
use crate::event::{parse_event, Decision, Event, Id, Payload};
use crate::json::to_json;
use crate::ports::ReadRequest;
use crate::state::{fold, RunState};

/// A state kept, and the event it was folded through.
pub(super) struct Folded {
    last: Id,
    state: Arc<RunState>,
}

fn erases(event: &Event) -> bool {
    matches!(event.payload, Payload::Decision(Decision::ValuesErased(_)))
}

impl Node {
    /// The run's state as its log stands, its spilled values back in their
    /// places: `head` 0 for a run with no log.
    ///
    /// A value the log says was erased is empty in it, and so is one the
    /// blob store has lost, which [`lost_values`](Self::lost_values) tells
    /// apart. The node keeps the states it read last, and reads of a log
    /// only what it gained.
    ///
    /// # Errors
    ///
    /// When a store does not answer, or holds what cannot be read.
    pub async fn state(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<RunState, NodeError> {
        let state = self.shared_state(run_id, stop).await?;
        Ok(Arc::unwrap_or_clone(state))
    }

    /// The values of the run that are in no blob the store holds, though no
    /// event records them as erased: the store lost them.
    ///
    /// # Errors
    ///
    /// When a store does not answer, or holds what cannot be read.
    pub async fn lost_values(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<Vec<AbsentValue>, NodeError> {
        let events = self.read(run_id, None, stop).await?;
        Ok(self.filled(run_id, events, stop).await?.1)
    }

    pub(super) async fn shared_state(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<Arc<RunState>, NodeError> {
        let begun = self.states.begin();
        let mut known = self.states.get(run_id);
        let held = known.is_some();
        let from = known
            .as_ref()
            .and_then(|known| NonZeroU64::new(known.state.head));
        let mut events = self.read(run_id, from, stop).await?;
        if let Some(kept) = &known {
            // The kept state stands only for a log that still holds its last
            // event, and nothing since that takes a value out of it.
            let stands = events.first().is_some_and(|event| event.id == kept.last)
                && !events.iter().skip(1).any(erases);
            if stands {
                events.remove(0);
            } else {
                known = None;
                events = self.read(run_id, None, stop).await?;
            }
        }
        let Some(through) = events.last().map(|event| event.id.clone()) else {
            if held && known.is_none() {
                self.states.forget(run_id);
            }
            return Ok(known.map(|known| known.state.clone()).unwrap_or_default());
        };
        let (events, lost) = self.filled(run_id, events, stop).await?;
        let from = known.map(|known| (*known.state).clone());
        let state = Arc::new(fold(&events, from));
        // A value lost may be put back in the store, so it is looked for
        // again.
        if state.is_terminal() {
            self.states.drop_ended(run_id);
        } else if lost.is_empty() {
            let state = state.clone();
            self.states.put(
                run_id,
                Arc::new(Folded {
                    last: through,
                    state,
                }),
                begun,
            );
        }
        Ok(state)
    }

    /// The run's log, its spilled values back in their places.
    pub(crate) async fn events(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<Vec<Event>, NodeError> {
        let events = self.read(run_id, None, stop).await?;
        Ok(self.filled(run_id, events, stop).await?.0)
    }

    /// What the run's log gained after the event of this seq, as
    /// [`events`](Self::events) gives it, `most` events of it at once.
    pub(crate) async fn events_after(
        &self,
        run_id: &Id,
        after: u64,
        most: u64,
        stop: &CancellationToken,
    ) -> Result<Vec<Event>, NodeError> {
        let req = ReadRequest {
            from_seq: Some(NonZeroU64::MIN.saturating_add(after)),
            limit: Some(most),
            ..ReadRequest::new(run_id.clone())
        };
        let events = asked(stop, self.log_store.read(req)).await?;
        Ok(self.filled(run_id, events, stop).await?.0)
    }

    /// The run's log as stored, from `from_seq` or its first event.
    pub(super) async fn read(
        &self,
        run_id: &Id,
        from_seq: Option<NonZeroU64>,
        stop: &CancellationToken,
    ) -> Result<Vec<Event>, NodeError> {
        let req = ReadRequest {
            from_seq,
            ..ReadRequest::new(run_id.clone())
        };
        asked(stop, self.log_store.read(req)).await
    }

    /// `events` with their spilled values back in their places, and those
    /// neither the store holds nor any of `events` erases.
    async fn filled(
        &self,
        run_id: &Id,
        mut events: Vec<Event>,
        stop: &CancellationToken,
    ) -> Result<(Vec<Event>, Vec<AbsentValue>), NodeError> {
        let spilled = events.iter().any(|event| event.blobs.is_some());
        let Some(blobs) = self.blobs.as_ref().filter(|_| spilled) else {
            return Ok((events, Vec::new()));
        };
        let carries = |event: &&Event| event.blobs.is_some() || erases(event);
        let stored: Vec<Value> = events.iter().filter(carries).map(to_json).collect();
        // What `stored` erases is left out by `stored_values` and `fill`.
        let held = asked(stop, stored_values(blobs.stored(), run_id, &stored)).await?;
        let (filled, mut lost) = fill(&stored, &held)?;
        let mut read = HashMap::new();
        for (event, stored) in filled.into_iter().zip(&stored) {
            let seq = stored["seq"].as_u64().unwrap_or_default();
            let event = parse_event(event).map_err(|source| NodeError::UnreadableLog {
                run_id: run_id.clone(),
                seq,
                source,
            })?;
            read.insert(seq, event);
        }
        for event in &mut events {
            if let Some(filled) = read.remove(&event.seq) {
                *event = filled;
            }
        }
        let erased = Erased::by(&stored);
        lost.retain(|value| !erased.has(value.seq, &value.path));
        Ok((events, lost))
    }
}
