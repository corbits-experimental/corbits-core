//! An input on its way from a caller into a run (§3.6).

use std::num::NonZeroU64;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{asked, unless_stopped, unput, Node, NodeError};
use crate::blobs::spill::{spill_one, SpillRefusal};
use crate::blobs::spilling::TakingBack;
use crate::blobs::store::{BlobStore, PutError};
use crate::blobs::{stored_form, value_entries};
use crate::event::text::Principal;
use crate::event::{Failure, Id, NewInput};
use crate::node::accept::accept_input;
use crate::node::erase::no_such_run;

/// Room left in an event for what the executor adds to an input.
const ENVELOPE_BYTES: usize = 1_024;
/// The most queued inputs read for another answer to the same gate.
const ANSWERS_READ: NonZeroU64 = NonZeroU64::new(100).unwrap();
/// The most queued inputs read for the same input queued before.
const REPEATS_READ: NonZeroU64 = NonZeroU64::new(1_000).unwrap();

/// The input under the caller's name, when the node knows it.
fn under(principal: Option<&Principal>, input: &NewInput) -> Value {
    let mut value = input.as_value().clone();
    if let Some(principal) = principal {
        let answers = input.kind() == "input.answer";
        let data = &mut value["data"];
        let named = if answers { &mut data["answer"] } else { data };
        named["principal"] = json!(principal);
    }
    value
}

impl Node {
    /// Queues a caller's input, `{ kind, data, blobs? }`, for a run, its
    /// large values moved to blobs first, and answers the input queued.
    /// `principal` is who the caller proved to be, and is written over
    /// whatever the input says; without it what the input says stands. An
    /// input id already queued for the run is not queued twice.
    ///
    /// # Errors
    ///
    /// [`NodeError::Refused`] with `no-such-run`, `too-large` or
    /// `blob-not-held`, or as [`accept_input`] or the inbox refuses it. After another
    /// error the input may be queued, and a repeat with the same input id is
    /// safe.
    pub async fn push_input(
        &self,
        run_id: &Id,
        input: Value,
        principal: Option<&Principal>,
        stop: &CancellationToken,
    ) -> Result<NewInput, NodeError> {
        let state = self.shared_state(run_id, stop).await?;
        if state.head == 0 || state.status.erased.is_some() {
            return Err(no_such_run(run_id).into());
        }
        let accepted = accept_input(&state, input)?;
        if accepted.kind() == "input.answer" {
            self.refuse_answered(run_id, &accepted, stop).await?;
        }
        let taking = self.blob_store().map(TakingBack::new);
        let blobs = taking.as_ref().map(|taking| taking as &dyn BlobStore);
        let given = under(principal, &accepted);
        let mut sent = false;
        let pushed = self
            .push_spilled(run_id, &given, blobs, &mut sent, stop)
            .await;
        let kept = match &pushed {
            Ok(Queued::Now(_)) => true,
            Ok(Queued::Before(_)) => false,
            Err(_) => sent,
        };
        if let Some(taking) = taking.filter(|_| !kept) {
            let taken = unput(taking, run_id, stop).await;
            if pushed.is_ok() {
                taken?;
            }
        }
        match pushed? {
            Queued::Now(input) | Queued::Before(input) => Ok(input),
        }
    }

    /// Refuses a second answer to a gate, whose first is still queued.
    async fn refuse_answered(
        &self,
        run_id: &Id,
        answer: &NewInput,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let gate_id = &answer.data()["gateId"];
        let queued = self.queued(run_id, ANSWERS_READ, stop).await?;
        let answers =
            |other: &NewInput| other.kind() == "input.answer" && other.data()["gateId"] == *gate_id;
        if queued.iter().any(answers) {
            let gate_id = gate_id.as_str().unwrap_or_default();
            return Err(Failure::new(
                "not-found",
                format!(
                    "no open gate {gate_id} on run {run_id}: an answer to it is already queued"
                ),
            )
            .into());
        }
        Ok(())
    }

    async fn push_spilled(
        &self,
        run_id: &Id,
        given: &Value,
        blobs: Option<&dyn BlobStore>,
        sent: &mut bool,
        stop: &CancellationToken,
    ) -> Result<Queued, NodeError> {
        let spilling = spill_one(blobs, run_id, given, self.spill_over, ENVELOPE_BYTES);
        let stored = match unless_stopped(stop, spilling).await? {
            Ok(stored) => stored,
            Err(SpillRefusal::TooLarge(why)) => return Err(Failure::new("too-large", why).into()),
            Err(SpillRefusal::BlobNotHeld(why)) => {
                return Err(Failure::new("blob-not-held", why).into());
            }
            Err(SpillRefusal::Put(PutError::Closed(_))) => return Err(no_such_run(run_id).into()),
            Err(SpillRefusal::Put(error)) => return Err(error.into()),
        };
        if let Some(problem) = stored_form(&stored) {
            return Err(Failure::new("invalid-request", format!("input: {problem}")).into());
        }
        let spilled = !value_entries(&stored).is_empty();
        let input = NewInput::new(stored).map_err(NodeError::Event)?;
        // The inbox keeps the first of an input pushed twice, and nothing
        // would name what was spilled for the second.
        if spilled {
            let queued = self.queued(run_id, REPEATS_READ, stop).await?;
            let id = input.input_id();
            if let Some(held) = queued.into_iter().find(|held| held.input_id() == id) {
                return Ok(Queued::Before(held));
            }
        }
        *sent = true;
        let pushed = asked(stop, self.inbox.push(run_id, input.clone(), None)).await?;
        if let Err(refused) = pushed {
            *sent = false;
            return Err(match refused.code() {
                Some("run-closed") => no_such_run(run_id).into(),
                _ => refused.into(),
            });
        }
        Ok(Queued::Now(input))
    }
}

/// An input the run's inbox holds, by this push or one before it.
enum Queued {
    Now(NewInput),
    Before(NewInput),
}
