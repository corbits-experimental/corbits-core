//! A run whose code changed under it waits for a person, or for the version it
//! last went on under: which gate it is parked at, and what decides it.

use std::sync::Arc;

use crate::director::{Director, Resolver};
use crate::event::decision::GateOpened;
use crate::event::Id;
use crate::state::views::GateView;
use crate::state::RunState;

/// The hash of the version a parked run last went on under, which it goes
/// back to wherever that is held: the code that parked it does not fit its
/// log.
pub fn went_on_under(state: &RunState) -> Option<&str> {
    let park = gate_now(state)?.parked.as_ref()?;
    Some(&park.went_on_hash)
}

/// The gate a run is parked at now, whoever parked it. One opened under
/// another version than the run is under is left from before, and says nothing
/// of it.
pub(crate) fn gate_now(state: &RunState) -> Option<&GateOpened> {
    let under = state.status.director_hash.as_deref();
    let mut gates = parked_under(state, under);
    gates.next().map(|open| &open.gate)
}

/// The open gates that parked the run as the cause of a decision came, whoever
/// opened them. `state` is what the decision is given, which already holds the
/// hash it is made under: a gate is held against the one before that.
pub(crate) fn parked_gates(state: &RunState) -> impl Iterator<Item = &GateView> {
    let status = &state.status;
    let is_new = status.moved_at == Some(state.head);
    let before = status.previous_hash.as_deref().filter(|_| is_new);
    parked_under(state, before.or(status.director_hash.as_deref()))
}

fn parked_under<'a>(
    state: &'a RunState,
    under: Option<&'a str>,
) -> impl Iterator<Item = &'a GateView> {
    state.gates.iter().filter(move |open| {
        let park = open.gate.parked.as_ref();
        park.is_some_and(|park| Some(&*park.director_hash) == under)
    })
}

/// The director that decides a run: a parked one's is the version it last went
/// on under, where that very one is held.
pub(crate) fn resolve(
    held: &dyn Resolver,
    run_id: &Id,
    state: &RunState,
) -> Option<Arc<dyn Director>> {
    let status = &state.status;
    let reference = status.director_ref.as_deref()?;
    let of = |hash| held.resolve_run(run_id, reference, hash);
    // For a hash it does not hold, a resolver may give another version.
    let back = went_on_under(state).and_then(|went_on| {
        of(Some(went_on))
            .filter(|found| found.hash() == went_on && found.director_ref() == reference)
    });
    let hash = status.director_hash.as_deref();
    back.or_else(|| of(hash.or(status.start_hash.as_deref())))
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::event::Event;
    use crate::state::fold;

    fn gate(id: &str, under: &str) -> Value {
        json!({
            "gateId": id,
            "type": "approval",
            "parked": { "directorHash": under, "wentOnHash": "h1" },
        })
    }

    #[test]
    fn a_gate_opened_under_another_version_is_not_the_one_a_run_is_parked_at() {
        let event = |seq: u64, kind: &str, data: Value| -> Event {
            let mut event = json!({
                "v": 1, "runId": "r", "seq": seq, "id": format!("e{seq}"),
                "at": "2026-11-24T10:00:00.000Z",
                "actor": { "executorId": "a", "lease": 1 },
                "kind": kind, "data": data,
            });
            if seq > 1 {
                event["causationId"] = json!("e1");
            }
            serde_json::from_value(event).unwrap()
        };
        let resolved = |hash| json!({ "directorRef": "d", "directorHash": hash });
        let trigger = json!({ "type": "manual", "payload": null });
        let started = json!({ "directorRef": "d", "trigger": trigger });
        let mut log = vec![
            event(1, "run.started", started),
            event(2, "director.resolved", resolved("h2")),
            event(3, "gate.opened", gate("saga-changed-1", "h2")),
            event(4, "director.resolved", resolved("h3")),
        ];
        let state = fold(&log, None);
        assert!(gate_now(&state).is_none());
        // Whoever decides first under h3 takes the run over from that gate.
        let ids: Vec<&str> = (parked_gates(&state).map(|open| &*open.gate.gate_id)).collect();
        assert_eq!(ids, ["saga-changed-1"]);
        log.push(event(5, "gate.opened", gate("saga-changed-2", "h3")));
        let state = fold(&log, None);
        assert_eq!(&*gate_now(&state).unwrap().gate_id, "saga-changed-2");
        let ids: Vec<&str> = (parked_gates(&state).map(|open| &*open.gate.gate_id)).collect();
        assert_eq!(ids, ["saga-changed-2"]);
    }
}
