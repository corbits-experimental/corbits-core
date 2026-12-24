//! A run whose code changed under it waits for a person, whom nobody told, or
//! for the version it last went on under.

use std::sync::Arc;

use serde_json::Value;

use crate::director::{Director, Resolver};
use crate::document;
use crate::event::decision::GateOpened;
use crate::event::{Decision, Failure, Id};
use crate::state::views::GateView;
use crate::state::RunState;
use crate::workflow::{self, Misfit};

/// Whether a gate of this id is one a run is parked at, by a workflow or by a
/// document.
pub(crate) fn is_parking(gate_id: &str) -> bool {
    workflow::is_parked_at(gate_id) || gate_id.starts_with(document::GATE)
}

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

/// Why a run now waits for a person here, and how it is freed, when one of
/// these parks it. Nobody looks for that gate, as one does for those a
/// workflow opens itself.
pub(crate) fn parked<'a>(decisions: impl IntoIterator<Item = &'a Decision>) -> Option<Failure> {
    decisions.into_iter().find_map(|decision| match decision {
        Decision::GateOpened(gate) => why(gate),
        _ => None,
    })
}

/// How the director does not fit the run, when the gate is one a run is parked
/// at by a workflow or a document: another director says it in its own words.
pub(crate) fn misfit_at(gate: &GateOpened) -> Option<Misfit> {
    let parked = gate.parked.as_ref()?;
    let problem = gate.request.as_ref()?.get("problem")?;
    if workflow::is_parked_at(&gate.gate_id) {
        let problem = serde_json::from_value(problem.clone()).ok()?;
        return Some(Misfit::Changed {
            problem,
            asked: None,
            instead: None,
        });
    }
    let steps = |key: &str| {
        let steps = problem[key].as_array().into_iter().flatten();
        steps.filter_map(Value::as_str).map(Into::into).collect()
    };
    (gate.gate_id.starts_with(document::GATE)).then(|| Misfit::Steps {
        from: parked.went_on_hash.to_string(),
        gone: steps("stepsNoLongerThere"),
        of_another_kind: steps("stepsOfAnotherKind"),
    })
}

/// Why a run waits at the gate and how it is freed, when it is one a run is
/// parked at. How the director does not fit is left out where the gate's
/// request was erased, which holds it: the marker alone says that it is parked.
pub(crate) fn why(gate: &GateOpened) -> Option<Failure> {
    let parked = gate.parked.as_ref()?;
    let at = &*gate.gate_id;
    let misfit = misfit_at(gate).map_or_else(String::new, |misfit| format!(": {misfit}"));
    if workflow::is_parked_at(at) {
        let freed = if parked.director_hash == parked.went_on_hash {
            "Its code changed under this very version: give the new code a version of its own, \
             hold the code it began with under this one, by `.previous(..)`, and approve the gate"
        } else {
            "Hold the version it last went on under too, by `.previous(..)`, and it goes on at \
             its next cause; approve the gate then to have that at once"
        };
        let why = format!(
            "the run is parked at gate {at}, for its workflow no longer does what its log \
             says{misfit}. {freed}. Deny it, and what it did is undone"
        );
        return Some(Failure::new(workflow::CHANGED, why));
    }
    if !at.starts_with(document::GATE) {
        return None;
    }
    let why = format!(
        "the run is parked at gate {at}, for its document changed from version {} to {}{misfit}. \
         Hold the old version too, by `.previous(..)`, and it goes on under that at its next \
         cause; approve the gate while that is not held, and it goes on under the new steps; \
         deny it and it fails. To be asked no more, name the old version's hash in `takes_over`",
        &*parked.went_on_hash, &*parked.director_hash
    );
    Some(Failure::new(document::CHANGED, why))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::event::Event;
    use crate::state::fold;

    fn gate(id: &str, under: &str, request: Option<&str>) -> Value {
        let mut data = json!({
            "gateId": id,
            "type": "approval",
            "parked": { "directorHash": under, "wentOnHash": "h1" },
        });
        if let Some(why) = request {
            data["request"] = json!({ "problem": { "why": why, "step": "pay" } });
        }
        data
    }

    fn opened(id: &str, request: Option<&str>) -> GateOpened {
        serde_json::from_value(gate(id, "h2", request)).unwrap()
    }

    #[test]
    fn a_park_whose_request_was_erased_still_says_how_it_is_freed() {
        for (id, code) in [
            ("durable-changed-1", workflow::CHANGED),
            ("workflow-changed-1", document::CHANGED),
        ] {
            let said = why(&opened(id, None)).unwrap();
            assert_eq!(said.code.as_deref(), Some(code));
            let words = &said.message;
            assert!(words.contains(".previous(..)"), "{words}");
            assert!(words.contains("eny it"), "{words}");
            assert!(misfit_at(&opened(id, None)).is_none());
        }
        let whole = why(&opened("durable-changed-1", Some("begins"))).unwrap();
        assert!(whole.message.contains("says: "), "{}", whole.message);
        assert!(why(&opened("saga-changed-1", None)).is_none());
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
            event(3, "gate.opened", gate("saga-changed-1", "h2", None)),
            event(4, "director.resolved", resolved("h3")),
        ];
        let state = fold(&log, None);
        assert!(gate_now(&state).is_none());
        // Whoever decides first under h3 takes the run over from that gate.
        let ids: Vec<&str> = (parked_gates(&state).map(|open| &*open.gate.gate_id)).collect();
        assert_eq!(ids, ["saga-changed-1"]);
        log.push(event(5, "gate.opened", gate("saga-changed-2", "h3", None)));
        let state = fold(&log, None);
        assert_eq!(&*gate_now(&state).unwrap().gate_id, "saga-changed-2");
        let ids: Vec<&str> = (parked_gates(&state).map(|open| &*open.gate.gate_id)).collect();
        assert_eq!(ids, ["saga-changed-2"]);
    }
}
