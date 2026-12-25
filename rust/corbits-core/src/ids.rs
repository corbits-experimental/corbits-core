//! Ids made of others: of an author's words, by the rules the TypeScript SDK
//! makes them, and of a timer's id. And what mints the ids of events.

use std::sync::Arc;

use crate::event::Id;
use crate::fnv::fnv1a64;

/// Mints the ids of events and intents; each must be new to every log.
pub type Ids = Arc<dyn Fn() -> Id + Send + Sync>;

/// The longest an id may be.
const MOST: usize = 128;

/// The longest name of a step or a child: what is made of one, such as
/// `timeout-<name>-3`, is an id too.
const NAME: usize = 100;

fn fits(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn within(raw: &str, most: usize) -> String {
    if !raw.is_empty() && raw.len() <= most && raw.chars().all(fits) {
        return raw.into();
    }
    let digest = fnv1a64(raw);
    let readable = raw.chars().map(|c| if fits(c) { c } else { '_' });
    let mut id: String = readable.take(most - digest.len() - 1).collect();
    id.push('_');
    id + &digest
}

/// `raw` when it is an id, else a readable start of it and its hash.
pub(crate) fn safe_id(raw: &str) -> Id {
    Id::new(within(raw, MOST)).expect("made of what an id may hold")
}

/// A name an author gave, whatever it holds, as an id others are made of.
/// Two names are never one id.
pub(crate) fn safe_name(raw: &str) -> String {
    within(raw, NAME)
}

/// The run id of a child: `child.run-id`. The step is
/// written without a `-`, so `a-b` of run `r` is not `b` of run `r-a`.
pub(crate) fn child_run_id(run: &str, step: &str, nth: u64) -> Id {
    let step = step.replace('_', "__").replace('-', "_h");
    safe_id(&format!("{run}-{step}-{nth}"))
}

/// What opens the id of every `input.timer`, and of no other input.
pub(crate) const TIMER_IDS: &str = "_timer-";

/// The input id `input.timer` fires a timer under (§3.6).
pub fn timer_input_id(timer_id: &str) -> String {
    format!("{TIMER_IDS}{timer_id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_those_of_the_reference() {
        // What `childRunId` of `packages/sdk/src/internal/definition/ids.ts` gives.
        assert_eq!(&*child_run_id("r", "a-b_c", 1), "r-a_hb__c-1");
        assert_ne!(child_run_id("r-a", "b", 1), child_run_id("r", "a-b", 1));
        let long = child_run_id(&"r".repeat(126), "kid", 1);
        assert_eq!(long.len(), 128);
        let raw = format!("{}-kid-1", "r".repeat(126));
        assert!(long.ends_with(&fnv1a64(&raw)));
    }

    #[test]
    fn a_name_of_anything_is_an_id_of_its_own() {
        assert_eq!(safe_name("page-1"), "page-1");
        let names = [
            "",
            "a b",
            "a_b",
            "Zürich",
            &"n".repeat(300),
            &"n".repeat(301),
        ];
        let mut ids: Vec<_> = names.iter().map(|name| safe_name(name)).collect();
        assert!(ids
            .iter()
            .all(|id| Id::new(id.as_str()).is_ok() && id.len() <= NAME));
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), names.len());
    }
}
