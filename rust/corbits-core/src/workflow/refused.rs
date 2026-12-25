//! What is refused where a function asks for it: the step is never begun, and
//! the function has the error at that place.

use serde_json::Value;

use crate::event::Failure;

/// The deepest a value given to a step may nest. An event has a bound of its
/// own, and what is sent lies within one.
pub(super) const DEEPEST: usize = 32;

/// An error of the function's own, at the step it asks for.
pub(super) fn refused(why: impl Into<String>) -> Failure {
    Failure::new("threw", why)
}

pub(super) fn not_whole() -> Failure {
    refused("a duration is one of whole milliseconds: leave out what is less than one")
}

/// Whether a value nests deeper than that, an empty array or object being 1.
pub(super) fn nests_deeper(value: &Value, than: usize) -> bool {
    fn fits(value: &Value, left: usize) -> bool {
        let mut within: Box<dyn Iterator<Item = &Value>> = match value {
            Value::Array(all) => Box::new(all.iter()),
            Value::Object(all) => Box::new(all.values()),
            _ => return true,
        };
        left > 0 && within.all(|one| fits(one, left - 1))
    }
    !fits(value, than)
}
