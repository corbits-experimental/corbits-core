//! What a person is told of a run that is parked, for its code changed under
//! it: how it does not fit, and how the run is freed.

use serde_json::Value;

use crate::document;
use crate::event::decision::GateOpened;
use crate::event::{Decision, Failure};
use crate::misfit::Misfit;
use crate::workflow;

/// Whether a gate of this id is one a run is parked at, by a workflow or by a
/// document.
pub(crate) fn is_parking(gate_id: &str) -> bool {
    workflow::is_parked_at(gate_id) || gate_id.starts_with(document::GATE)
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

    fn gate(id: &str, request: Option<&str>) -> Value {
        let mut data = json!({
            "gateId": id,
            "type": "approval",
            "parked": { "directorHash": "h2", "wentOnHash": "h1" },
        });
        if let Some(why) = request {
            data["request"] = json!({ "problem": { "why": why, "step": "pay" } });
        }
        data
    }

    fn opened(id: &str, request: Option<&str>) -> GateOpened {
        serde_json::from_value(gate(id, request)).unwrap()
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
}
