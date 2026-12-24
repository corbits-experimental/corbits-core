//! Which open gate a caller means by a name, and how gates are listed.

use crate::event::decision::GateOpened;
use crate::event::{Decision, Event, Payload};
use crate::readers::OpenGate;
use crate::state::GateView;
use crate::time::instant_ms;
use crate::workflow::step_name;

/// Whether a step of this name opened the gate, as its own id says or that of
/// its step.
fn is_of_step(gate: &GateOpened, name: &str) -> bool {
    is_of(&gate.gate_id, name) || gate.step_id.as_ref().is_some_and(|id| is_of(id, name))
}

/// Whether the gate holds back a call of the tool of this name.
fn is_of_tool(gate: &GateOpened, name: &str) -> bool {
    gate.call.as_ref().is_some_and(|call| call.name == name)
}

/// Whether the gate is one of a step or of a tool of this name.
pub(crate) fn asks(gate: &GateOpened, name: &str) -> bool {
    is_of_step(gate, name) || is_of_tool(gate, name)
}

/// A gate that is open, in whatever it is found.
pub(crate) trait Opened {
    fn view(&self) -> &GateView;
}

impl Opened for GateView {
    fn view(&self) -> &GateView {
        self
    }
}

impl Opened for OpenGate {
    fn view(&self) -> &GateView {
        &self.gate
    }
}

/// The one of these open gates that `name` is for. Of a step it is the
/// newest: an earlier one is a question the run may have left. Of a tool it is
/// the oldest, so that several calls of one tool are answered in the order the
/// model made them, each once.
pub(crate) fn meant<'a, G: Opened>(
    gates: impl IntoIterator<Item = &'a G>,
    name: &str,
) -> Option<&'a G> {
    let gates: Vec<&G> = gates.into_iter().collect();
    let opened_at = |gate: &&G| instant_ms(&gate.view().opened_at);
    let of_step = gates.iter().copied();
    let of_step = of_step.filter(|gate| is_of_step(&gate.view().gate, name));
    let of_tool = gates.iter().copied();
    let of_tool = of_tool.filter(|gate| is_of_tool(&gate.view().gate, name));
    let newest = of_step.max_by_key(opened_at);
    newest.or_else(|| of_tool.min_by_key(opened_at))
}

/// Whether the run ever opened a gate of this very id. An answer sent to it
/// twice is no answer to a later one of the same step.
pub(crate) fn was_opened(events: &[Event], gate_id: &str) -> bool {
    events.iter().any(|event| match &event.payload {
        Payload::Decision(Decision::GateOpened(gate)) => *gate.gate_id == *gate_id,
        _ => false,
    })
}

/// Gates as a refusal lists them: `manager, approval-10-0 (deploy)`, the
/// tool's name where a call is held back.
pub(crate) fn listed<'a>(gates: impl IntoIterator<Item = &'a GateOpened>) -> String {
    let told = |gate: &GateOpened| match &gate.call {
        Some(call) => format!("{} ({})", gate.gate_id, call.name),
        None => gate.gate_id.to_string(),
    };
    let told: Vec<String> = gates.into_iter().map(told).collect();
    told.join(", ")
}

/// Whether an id is one made of this name: its first, or, as `manager-2`, a
/// later one.
fn is_of(gate_id: &str, name: &str) -> bool {
    let numbered = |(base, nth): (&str, &str)| {
        nth.parse::<u64>().is_ok_and(|nth| nth > 1)
            && (base == name || step_name(&format!("{name}-{nth}")) == gate_id)
    };
    gate_id == name
        || gate_id == &*crate::ids::safe_name(name)
        || gate_id == step_name(name)
        || gate_id.rsplit_once('-').is_some_and(numbered)
        || is_hashed(gate_id, name)
}

/// Of a name that is no id, a later step's id is a hash with its number in
/// it.
fn is_hashed(gate_id: &str, name: &str) -> bool {
    let plain = step_name(name) == name;
    !plain && (2..=100).any(|nth| step_name(&format!("{name}-{nth}")) == gate_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gate_goes_by_the_name_of_its_step() {
        for (gate, name) in [
            ("manager", "manager"),
            ("manager-2", "manager"),
            ("manager-2", "manager-2"),
        ] {
            assert!(is_of(gate, name), "{gate} {name}");
        }
        for (gate, name) in [
            ("manager", "manger"),
            ("manager-1", "manager"),
            ("manager-x", "manager"),
            ("manager-2", "manager-3"),
            ("line-manager", "manager"),
        ] {
            assert!(!is_of(gate, name), "{gate} {name}");
        }
        // Names that are no ids are written as some.
        let name = "the manager's word";
        assert!(is_of(&step_name(name), name));
        assert!(is_of(&step_name(&format!("{name}-3")), name));
        assert!(!is_of(&step_name("another"), name));
    }
}
