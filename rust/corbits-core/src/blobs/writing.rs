//! The blobs of an event a node writes itself, a start or an input, which the
//! log or the inbox may still refuse (§3.7).

use serde_json::Value;

use super::bytes::{copy_blobs, hand_off, listing_bytes, renamed};
use super::entries;
use super::spill::{spill_one, SpillRefusal};
use super::spilling::TakingBack;
use super::store::{BlobStore, PutError};
use crate::event::shapes::BlobEntry;
use crate::event::Id;
use crate::ports::PortCall;

/// The entries a carrier has once it is appended: those of its `blobs`, and
/// the bytes its payloads name.
pub(crate) fn entries_to_be(carrier: &Value) -> Vec<BlobEntry> {
    entries(&listing_bytes(carrier.clone()))
}

/// What is put into the blobs of a run for an event on its way there. Whoever
/// writes the event calls [`take_back`](Self::take_back) once it is refused,
/// for then nothing names what was put.
pub(crate) struct Writing<'a> {
    puts: Option<TakingBack<'a>>,
    run_id: &'a Id,
    /// The size over which a value leaves its event.
    over: usize,
}

impl<'a> Writing<'a> {
    pub fn new(blobs: Option<&'a dyn BlobStore>, run_id: &'a Id, over: usize) -> Self {
        Self {
            puts: blobs.map(TakingBack::new),
            run_id,
            over,
        }
    }

    fn blobs(&self) -> Option<&dyn BlobStore> {
        self.puts.as_ref().map(|puts| puts as &dyn BlobStore)
    }

    /// The run's first event as it is stored, with the bytes a child's input
    /// names copied from its parent.
    pub async fn start(&self, event: Value) -> Result<Value, SpillRefusal> {
        let event = self.handed(event).await?;
        self.input(&event, 0).await
    }

    /// An input as it is stored, with `room` for the envelope still to join
    /// it.
    pub async fn input(&self, input: &Value, room: usize) -> Result<Value, SpillRefusal> {
        spill_one(self.blobs(), self.run_id, input, self.over, room).await
    }

    /// What another run hands this one, the bytes it names copied from there.
    pub async fn handed(&self, carrier: Value) -> Result<Value, PutError> {
        hand_off(self.blobs(), self.run_id, carrier).await
    }

    /// Events of the run `from`, all that their `blobs` name copied from
    /// there.
    pub async fn copied(&self, from: &Id, events: Vec<Value>) -> Result<Vec<Value>, PutError> {
        let Some(blobs) = self.blobs() else {
            return Ok(events);
        };
        let listed = events.iter().flat_map(entries);
        let ids = listed.map(|entry| entry.blob.to_string()).collect();
        let names = copy_blobs(blobs, from, self.run_id, ids).await?;
        let events = events.into_iter().map(|event| renamed(event, &names));
        Ok(events.collect())
    }

    /// Deletes what was put.
    pub async fn take_back(self) -> PortCall<()> {
        match self.puts {
            Some(puts) => puts.unput(self.run_id).await,
            None => Ok(()),
        }
    }
}
