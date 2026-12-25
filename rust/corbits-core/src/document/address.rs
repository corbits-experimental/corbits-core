//! Where a run or a loop's child goes.

use serde_json::Value;

use super::select::Context;
use super::{registry::Child, Address as Said, Bound, Placement};
use crate::event::{Failure, Name};
use crate::json::stringify;

pub(super) struct Address {
    pub reference: String,
    pub hash: Option<String>,
    pub pool: Option<String>,
    /// How long the child may wait to be started, in milliseconds.
    pub within: Option<u64>,
}

/// The access word of a spawn: `director:<ref>`, and `@<pool>` in one.
pub(super) fn spawn_word(to: &Address) -> String {
    let pool = to.pool.as_ref().map(|pool| format!("@{pool}"));
    format!("director:{}{}", to.reference, pool.unwrap_or_default())
}

/// One half as the step starts, and whether the definition fixed it.
fn chosen(id: &str, field: &str, value: &Said, on: &Context) -> Result<(String, bool), Failure> {
    let (selector, declared) = match value {
        Said::Name(name) => return Ok((name.clone(), true)),
        Said::Read { from, among } => (from, among),
    };
    let fail = |code: &str, why: String| Failure::new(code, format!("step {id}: {why}"));
    let read = on.read(selector).map_err(|why| {
        fail(
            "invalid-input",
            format!("its {field} did not resolve: {why}"),
        )
    })?;
    let read = read.unwrap_or_default();
    let name = match &read {
        Value::String(name) if Name::new(name.as_str()).is_ok() => name.clone(),
        other => {
            let got = stringify(other);
            let why = format!("its {field} must be a name, got {got}");
            return Err(fail("invalid-input", why));
        }
    };
    match declared {
        None => Ok((name, false)),
        Some(names) if names.contains(&name) => Ok((name, true)),
        Some(names) => {
            let names = names.join(", ");
            let why = format!("its {field} {name} is not one it declares ({names})");
            Err(fail(&format!("{field}-not-declared"), why))
        }
    }
}

/// The address a step spawns to, and whether the definition fixed it; one it
/// did not is asked of access first.
pub(super) fn resolve(
    id: &str,
    (director, placed): (&Said, &Placement),
    bound: &Bound,
    on: &Context,
) -> Result<(Address, bool), Failure> {
    let (reference, fixed) = chosen(id, "ref", director, on)?;
    let pool = placed.pool.as_ref();
    let pool = pool.map(|pool| chosen(id, "pool", pool, on)).transpose()?;
    let pool_fixed = pool.as_ref().is_none_or(|(_, fixed)| *fixed);
    // A name a selector read is no version's: whoever serves it runs its own.
    let named = matches!(director, Said::Name(_));
    let child = bound.child(&reference).filter(|_| named);
    let to = Address {
        hash: child.and_then(Child::hash).map(ToOwned::to_owned),
        reference,
        pool: pool.map(|(pool, _)| pool),
        within: placed.schedule_to_start_ms,
    };
    Ok((to, fixed && pool_fixed))
}
