//! An input on its way from a caller into a run (§3.6).

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{asked, run_id_of, Done, Node};
use crate::blobs::spill::{spill_one, SpillRefusal};
use crate::blobs::store::Deleting;
use crate::blobs::value_entries;
use crate::event::{Failure, NewInput};
use crate::node::accept::accept_input;
use crate::node::erase::no_such_run;
use crate::ports::PullRequest;

/// Room left in an event for what the executor adds to an input.
const ENVELOPE_BYTES: usize = 1_024;
/// The most queued inputs read for another answer to the same gate.
const QUEUED_READ: u64 = 100;

/// The input under the caller's name, when the node knows it.
fn under(principal: Option<&str>, input: &NewInput) -> Value {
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
    /// Queues a caller's input for a run, its large values spilled first,
    /// and answers the input queued.
    pub async fn push_input(
        &self,
        run_id: &str,
        input: Value,
        principal: Option<&str>,
        stop: &CancellationToken,
    ) -> Done<Result<NewInput, Failure>> {
        let run_id = match run_id_of(run_id) {
            Ok(run_id) => run_id,
            Err(refused) => return Ok(Err(refused)),
        };
        let state = self.state(&run_id, stop).await?;
        if state.head == 0 || state.status.erased.is_some() {
            return Ok(Err(no_such_run(&run_id)));
        }
        let accepted = match accept_input(&state, input) {
            Ok(accepted) => accepted,
            Err(refused) => return Ok(Err(refused)),
        };
        if accepted.kind() == "input.answer" {
            let gate_id = &accepted.data()["gateId"];
            let req = PullRequest {
                run_id: run_id.clone(),
                max: QUEUED_READ,
                wait_ms: None,
            };
            let queued = asked(stop, self.inbox.pull(req)).await?;
            let answers = |other: &NewInput| {
                other.kind() == "input.answer" && other.data()["gateId"] == *gate_id
            };
            if queued.iter().any(answers) {
                let gate_id = gate_id.as_str().unwrap_or_default();
                return Ok(Err(Failure::new(
                    "not-found",
                    format!(
                        "no open gate {gate_id} on run {run_id}: an answer to it is already queued"
                    ),
                )));
            }
        }
        let given = under(principal, &accepted);
        let blobs = self.blobs.as_deref();
        let stored = match spill_one(blobs, &run_id, &given, self.spill_over, ENVELOPE_BYTES) {
            Ok(stored) => stored,
            Err(SpillRefusal::TooLarge(why)) => return Ok(Err(Failure::new("too-large", why))),
            Err(SpillRefusal::BlobNotHeld(why)) => {
                return Ok(Err(Failure::new("blob-not-held", why)));
            }
            Err(SpillRefusal::Closed(_)) => return Ok(Err(no_such_run(&run_id))),
        };
        let had = value_entries(&given);
        let mut put = value_entries(&stored);
        put.retain(|entry| !had.iter().any(|had| had.blob == entry.blob));
        let input = NewInput::new(stored);
        let input = input.map_err(|error| super::NodeError::Invalid(error.to_string()))?;
        let pushed = self.inbox.push(&run_id, input.clone(), None);
        if asked(stop, pushed).await?.is_ok() {
            return Ok(Ok(input));
        }
        if let Some(blobs) = blobs.filter(|_| !put.is_empty()) {
            let ids = put.iter().map(|entry| entry.blob.to_string()).collect();
            blobs.delete(&run_id, &Deleting::Only(ids))?;
        }
        Ok(Err(no_such_run(&run_id)))
    }
}
