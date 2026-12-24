//! A fork's cut (§3.1): the prefix of a log another run may start from.

use serde_json::Value;

use super::erase::no_such_run;
use crate::blobs::spill::Erased;
use crate::blobs::value_entries;
use crate::event::{Failure, Id, FORMAT};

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

/// The first `through` events of `log`, the whole log of run `run_id`.
///
/// # Errors
///
/// Why it is not cut there: `no-such-run` for an empty log, `not-found` past
/// its end, `invalid-request` inside a batch, naming where it may be cut,
/// and `unsupported-format` for events this crate does not write.
pub fn prefix_of<'a>(run_id: &Id, log: &'a [Value], through: u64) -> Result<&'a [Value], Failure> {
    if log.is_empty() {
        return Err(no_such_run(run_id));
    }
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
    // `1.0` is the number `1`, as `parse_event` reads it.
    #[allow(clippy::cast_precision_loss, reason = "a format is a small number")]
    let unread = |event: &&Value| event["v"].as_f64() != Some(FORMAT as f64);
    if let Some(event) = prefix.iter().find(unread) {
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
///
/// # Errors
///
/// `not-found`, naming the first value that was erased or is not held.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_format_is_a_number_however_it_is_written() {
        let run_id = Id::new("r").unwrap();
        let log = |v: Value| [serde_json::json!({ "v": v, "seq": 1, "kind": "run.started" })];
        assert!(prefix_of(&run_id, &log(serde_json::json!(1.0)), 1).is_ok());
        let refused = prefix_of(&run_id, &log(serde_json::json!(2)), 1).unwrap_err();
        assert_eq!(refused.code(), Some("unsupported-format"));
    }
}
