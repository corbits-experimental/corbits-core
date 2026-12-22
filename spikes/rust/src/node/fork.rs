//! A fork's cut (§3.1): the prefix of a log another run may start from.

use serde_json::Value;

use super::erase::no_such_run;
use crate::blobs::spill::Erased;
use crate::blobs::value_entries;
use crate::event::{Failure, FORMAT};

/// Whether a log may be cut after its first `through` events: not between
/// the events of one batch.
fn cuttable(log: &[Value], through: usize) -> bool {
    let Some(next) = log.get(through) else {
        return true;
    };
    let kind = next["kind"].as_str().unwrap_or_default();
    through == 1
        || kind.starts_with("input.")
        || kind.starts_with("outcome.")
        || kind == "values.erased"
}

/// The first `through` events of a run's log, or why it is not cut there.
pub fn prefix_of(log: &[Value], through: u64) -> Result<&[Value], Failure> {
    let run_id = log.first().and_then(|event| event["runId"].as_str());
    let Some(run_id) = run_id else {
        return Err(no_such_run(""));
    };
    let count = usize::try_from(through).unwrap_or(usize::MAX);
    if count < 1 || count > log.len() {
        let message = format!("run {run_id} has no event at seq {through}");
        return Err(Failure::new("not-found", message));
    }
    if !cuttable(log, count) {
        let below = (1..count).rev().find(|at| cuttable(log, *at));
        let above = (count + 1..=log.len()).find(|at| cuttable(log, *at));
        let near: Vec<String> = below.iter().chain(&above).map(usize::to_string).collect();
        return Err(Failure::new("invalid-request", format!(
            "run {run_id} cannot be cut through seq {through}: the event after it belongs to the same batch; cut through {}",
            near.join(" or "),
        )));
    }
    let prefix = &log[..count];
    if let Some(event) = prefix.iter().find(|event| event["v"] != FORMAT) {
        let message = format!(
            "seq {}: format {}, and this reader reads up to {FORMAT}",
            event["seq"], event["v"]
        );
        return Err(Failure::new("unsupported-format", message));
    }
    Ok(prefix)
}

/// The blobs of the prefix's values, in order.
pub fn value_blobs(prefix: &[Value]) -> Vec<String> {
    let entries = prefix.iter().flat_map(value_entries);
    entries.map(|entry| entry.blob.to_string()).collect()
}

/// Refuses a cut whose content was erased: `sizes` are what the node's
/// store holds of `value_blobs`.
pub fn check_values(log: &[Value], prefix: &[Value], sizes: &[Option<u64>]) -> Result<(), Failure> {
    let erased = Erased::by(log);
    let mut sizes = sizes.iter();
    for event in prefix {
        for entry in value_entries(event) {
            let held = sizes.next().copied().flatten().is_some();
            if !held || erased.has(event["seq"].as_u64(), &entry.path) {
                return Err(Failure::new("not-found", format!(
                    "run {}'s value at seq {} {} is erased or not in the node's blob store: a run whose content was erased is not forked",
                    event["runId"].as_str().unwrap_or_default(), event["seq"], entry.path,
                )));
            }
        }
    }
    Ok(())
}
