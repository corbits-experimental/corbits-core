//! The steps of a document as the engine reads them, and the ids made of
//! theirs.

use crate::selector::Selector;
use crate::step::{Step, StepKind};

/// The steps, checked and with what each reads filled in.
#[doc(hidden)]
#[derive(Clone, Debug)]
#[allow(clippy::exhaustive_structs, reason = "for the engine alone")]
#[allow(missing_docs, reason = "for the engine alone")]
pub struct Flow {
    pub id: String,
    /// In the order they were written, which only what is refused first
    /// follows: whatever reaches the log follows [`Flow::ids`].
    pub steps: Vec<(String, Step)>,
    pub tools: Option<Vec<String>>,
    pub output: Option<Selector>,
}

#[allow(missing_docs, reason = "for the engine alone")]
impl Flow {
    pub fn step(&self, id: &str) -> Option<&Step> {
        let held = self.steps.iter().find(|(name, _)| name == id);
        held.map(|(_, step)| step)
    }

    /// The steps' ids in ascending code-unit order, which for ids is their
    /// bytes'.
    pub fn ids(&self) -> Vec<&str> {
        sorted(&self.steps)
    }

    /// The steps that route their failure to `id`.
    pub fn sources(&self, id: &str) -> Vec<&str> {
        let routes = self
            .steps
            .iter()
            .filter(|(_, step)| step.route() == Some(id));
        let mut ids: Vec<&str> = routes.map(|(other, _)| other.as_str()).collect();
        ids.sort_unstable();
        ids
    }
}

fn sorted(steps: &[(String, Step)]) -> Vec<&str> {
    let mut ids: Vec<&str> = steps.iter().map(|(id, _)| id.as_str()).collect();
    ids.sort_unstable();
    ids
}

/// A race's racers, `<race>-<name>` each, in name order.
#[doc(hidden)]
pub fn racer_ids(race: &str, step: &Step) -> Vec<String> {
    let StepKind::Race(racers) = &step.kind else {
        return Vec::new();
    };
    let named = sorted(racers).into_iter();
    named.map(|name| format!("{race}-{name}")).collect()
}

/// The map and the index `<map>-<index>` spells.
#[doc(hidden)]
pub fn item_of(id: &str) -> Option<(&str, &str)> {
    let (map, index) = id.rsplit_once('-')?;
    let digits = !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit());
    (digits && !map.is_empty()).then_some((map, index))
}
