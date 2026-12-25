//! A run that comes from another version of the document: whether it goes on,
//! waits for a person or is denied.

use serde_json::json;

use super::{
    intent_id, intent_of, is_live_child_of, value_ref, wait_timer, Decide, CHILD, ISSUERS,
};
use crate::director::{Cause, Draft, On};
use crate::document::{racer_ids, LoadedDocument, CHANGED, GATE};
use crate::document::{Step, StepKind};
use crate::event::decision::{GateOpened, GateType, Parked};
use crate::event::input::ChildStatus;
use crate::event::{Decision, Failure, Id};
use crate::ids::{child_run_id, safe_id};
use crate::misfit::Misfit;
use crate::parked::parked_gates;
use crate::readers::spawn_order;
use crate::refs::ref_value;
use crate::state::{ChildView, GateView, RunState, StepPhase, StepView};
use crate::time::iso_ms;

/// Where a run stands that may come from another version than this one.
pub(super) enum Version {
    /// It is under the version it was.
    AsEver,
    /// A person, or a version that takes it over, let it go on.
    GoesOn,
    /// Back under the version it was parked from, where what it asked for is
    /// as it was.
    Back,
    /// It comes from this version, and its log is to be held against the
    /// workflow, which parks it or lets it go on.
    Tried(String),
    /// It waits for a person.
    Parked,
    /// Someone said that it may not go on, and why.
    Denied(String),
}

/// The gate a parked run waits at: one a document parked it at, or that
/// another director did which had the run in between.
fn gate_of(state: &RunState) -> Option<&GateView> {
    let mut own = parked_gates(state).filter(|open| open.gate.gate_id.starts_with(GATE));
    own.next().or_else(|| parked_gates(state).next())
}

pub(super) fn version_of(loaded: &LoadedDocument, state: &RunState, on: &On<'_>) -> Version {
    let Some(gate) = gate_of(state) else {
        // Every later decision is under the version this head brought.
        let is_new = state.status.moved_at == Some(state.head);
        return match state.status.previous_hash.as_ref().filter(|_| is_new) {
            None => Version::AsEver,
            Some(from) if loaded.takes(from) => Version::GoesOn,
            Some(from) => Version::Tried(from.clone()),
        };
    };
    let answer = match on {
        On::Answer(to, answer) if **to == *gate.gate.gate_id => Some(answer),
        _ => None,
    };
    if let Some(answer) = answer.filter(|answer| !answer.is_approved()) {
        let why = answer.reason.clone();
        return Version::Denied(why.unwrap_or_else(|| "its workflow changed under it".into()));
    }
    let now = state.status.director_hash.as_deref().unwrap_or_default();
    let park = gate.gate.parked.as_ref();
    let was = park.map_or("", |park| &*park.went_on_hash);
    if now == was {
        return Version::Back;
    }
    // What it takes over is no part of its hash, so the version that parked
    // the run may take it over by now.
    if loaded.takes(was) {
        return Version::GoesOn;
    }
    if park.is_some_and(|park| &*park.director_hash == now) {
        return match answer {
            Some(_) => Version::GoesOn,
            None => Version::Parked,
        };
    }
    // What the open gate asks about is no longer what would run.
    Version::Tried(was.to_owned())
}

/// Whether the run whose state is `state` could go on under this version.
pub(in crate::document) fn fits(loaded: &LoadedDocument, state: &RunState) -> Result<(), Misfit> {
    let Some(under) = &state.status.director_hash else {
        return Ok(());
    };
    let now = &*loaded.hash;
    // Without a gate someone may have let it go on under this version, steps
    // gone or not.
    let park = gate_of(state).and_then(|open| open.gate.parked.as_ref());
    let from = park.map_or(&**under, |park| &*park.went_on_hash);
    if now == from || loaded.takes(from) || state.is_terminal() {
        return Ok(());
    }
    let at = state.status.started_at.clone();
    let cause = Cause::Started {
        at: at.unwrap_or_else(|| iso_ms(0)),
    };
    let decide = Decide {
        flow: loaded.document.flow(),
        bound: &loaded.bound,
        d: Draft::new(state, &cause),
        held: true,
        said: None,
        answered: None,
    };
    let texts = |ids: Vec<Id>| ids.iter().map(Id::to_string).collect();
    decide.misfit().map_or(Ok(()), |(gone, of_another_kind)| {
        Err(Misfit::Steps {
            from: from.into(),
            gone: texts(gone),
            of_another_kind: texts(of_another_kind),
        })
    })
}

// A run that comes from another version.
impl Decide<'_> {
    /// What of the log the workflow has no place for, if anything: the steps
    /// that are gone, and those of another kind.
    pub(super) fn misfit(&self) -> Option<(Vec<Id>, Vec<Id>)> {
        let (mut gone, mut of_another_kind) = (Vec::new(), Vec::new());
        for (id, step) in &self.d.state().steps {
            match self.step(id) {
                None => gone.push(id.clone()),
                Some(def)
                    if step.phase == StepPhase::Running
                        && !self.begun_as(step).contains(&def.kind.name()) =>
                {
                    of_another_kind.push(id.clone());
                }
                Some(_) => {}
            }
        }
        let fits = gone.is_empty() && of_another_kind.is_empty();
        (!fits).then_some((gone, of_another_kind))
    }

    /// The kinds a running step can have begun as, told by what its attempt
    /// issued. A run and a loop issue the same, and a map and a race nothing.
    fn begun_as(&self, step: &StepView) -> &'static [&'static str] {
        let (state, id) = (self.d.state(), &step.step_id);
        let asked = |kinds: &&&[&str]| {
            let mut kinds = kinds.iter();
            kinds.any(|kind| state.intent_ids.has(&intent_of(kind, id, step.attempt)))
        };
        if let Some(kinds) = ISSUERS.iter().find(asked) {
            return kinds;
        }
        if !self.awaited_by(id).is_empty() {
            return &["receive"];
        }
        if self.waits(id) {
            return &["wait"];
        }
        match self.child_of(step) {
            Some(_) => CHILD,
            None => &["map", "race"],
        }
    }

    fn waits(&self, id: &Id) -> bool {
        let timer = wait_timer(id);
        let mut timers = self.d.state().timers.iter();
        timers.any(|one| !one.fired && one.timer_id == timer)
    }

    /// The last child the step's attempt spawned, live or completed: of an
    /// earlier attempt the view holds those that failed, or that the step let
    /// go.
    fn child_of(&self, step: &StepView) -> Option<&ChildView> {
        let own = child_run_id(&self.run_id(), &step.step_id, step.attempt);
        let of_attempt = |child: &&ChildView| {
            child.step_id.as_ref() == Some(&step.step_id)
                && !child.cancel_requested
                && match child.status {
                    None => true,
                    Some(ChildStatus::Completed) => step.attempt == 1 || child.child_run_id == own,
                    Some(_) => false,
                }
        };
        spawn_order(self.d.state())
            .into_iter()
            .rfind(|child| of_attempt(child))
    }

    /// Clears what the run was parked at in `state`, as the cause came. Nobody
    /// else clears another director's.
    pub(super) fn leave_gates(&mut self, state: &RunState) {
        for open in parked_gates(state) {
            self.d.close_gate(&open.gate.gate_id);
        }
    }

    /// Asks a person whether the run goes on. A gate of its own for each
    /// change of version, so an answer meant for an earlier one names a gate
    /// not open.
    pub(super) fn ask(&mut self, from: &str, gone: &[Id], of_another_kind: &[Id]) {
        let state = self.d.state();
        let request = json!({ "problem": {
            "why": "version",
            "stepsNoLongerThere": gone,
            "stepsOfAnotherKind": of_another_kind,
        } });
        let id = safe_id(&format!("{GATE}{}", state.status.times_moved.max(1)));
        let mut gate = GateOpened::new(id, GateType::Approval);
        gate.request = Some(request);
        let under = state.status.director_hash.as_deref();
        gate.parked = Parked::new(under.unwrap_or_default(), from);
        self.d.append(Decision::GateOpened(gate));
    }

    /// Begins what was booked and not begun, for the steps under way the
    /// workflow still has. One it has not is let be, for
    /// nothing waits for it.
    ///
    /// The receives first, as a race starts its racers, so that nothing is
    /// begun for one that a kept input decides.
    pub(super) fn catch_up(&mut self, is_back: bool) {
        let defs = self.step_ids().into_iter().filter_map(|id| {
            let def = self.step(&id)?;
            Some((id, def))
        });
        let (receives, others): (Vec<_>, Vec<_>) =
            defs.partition(|(_, def)| matches!(def.kind, StepKind::Receive { .. }));
        for (id, def) in receives.into_iter().chain(others) {
            if let Some(step) = self.running(&id).filter(|_| !self.has_lost(&id)) {
                self.go_on(&def, &step, is_back);
            }
        }
    }

    /// Whether the step races and its race is decided, so that it is about to
    /// be stopped.
    fn has_lost(&self, id: &str) -> bool {
        let mut steps = self.flow.steps.iter();
        steps.any(|(race, step)| {
            let ids = racer_ids(race, step);
            ids.iter().any(|racer| racer == id) && self.decider(&ids).is_some()
        })
    }

    /// Whether access has answered for a child the step has not started,
    /// before the cause of this decision.
    fn had_leave(&self, step: &StepView) -> bool {
        let state = self.d.state();
        let ids = CHILD
            .iter()
            .map(|kind| intent_of(kind, &step.step_id, step.attempt));
        let asked: Vec<Id> = ids.filter(|id| state.intent_ids.has(id)).collect();
        let is_open =
            |id: &Id| self.answered.as_ref() == Some(id) || state.in_flight_intent(id).is_some();
        !asked.is_empty() && !asked.iter().any(is_open) && self.child_of(step).is_none()
    }

    /// The run goes on under another workflow, and the step had leave for a
    /// child it has not started, or waits for a person's. Leave is for the
    /// address it was asked for, which nothing keeps once access has answered:
    /// what this workflow fixes needs none, and for the rest the step fails,
    /// to ask anew by its `retry`.
    fn leave_is_void(&mut self, def: &Step, step: &StepView) {
        self.close_gates_of(&step.step_id);
        match self.address(def, &step.step_id) {
            Some(Ok((to, true))) => self.spawn_first(def, step, &to),
            Some(Ok(_)) => self.fail_of_another_address(def, step),
            Some(Err(error)) => self.fail(def, step, error, true),
            None => {}
        }
    }

    pub(super) fn fail_of_another_address(&mut self, def: &Step, step: &StepView) {
        let message = format!(
            "step {}: leave to start its child was asked under another workflow",
            step.step_id
        );
        self.fail(def, step, Failure::new(CHANGED, message), false);
    }

    fn go_on(&mut self, def: &Step, step: &StepView, is_back: bool) {
        // A gate that asks for leave of old is no wait: nobody is to answer
        // it now.
        let is_void = def.child().is_some() && !is_back && self.had_leave(step);
        if !is_void && self.is_under_way(step) {
            return;
        }
        let of = step.input.as_ref().map(ref_value).unwrap_or_default();
        // A race read any input, a map only a list: with another the map would
        // hold no item, and complete having done nothing.
        let same = self.begun_as(step).contains(&def.kind.name())
            && (!matches!(def.kind, StepKind::Map { .. }) || of.is_array());
        if !same {
            return self.fail_of_another_kind(def, step);
        }
        match &def.kind {
            StepKind::Receive { .. } => self.receive(def, step, &of),
            StepKind::Run { .. } | StepKind::Loop { .. } => {
                self.go_on_with_child(def, step, is_void);
            }
            _ => {}
        }
    }

    /// By how far its child came: it is done, may start, or is to be asked
    /// for.
    fn go_on_with_child(&mut self, def: &Step, step: &StepView, is_void: bool) {
        let last = self.child_of(step).cloned();
        if let Some(last) = last.filter(|last| last.status == Some(ChildStatus::Completed)) {
            if matches!(def.kind, StepKind::Loop { .. }) {
                return self.iterate(def, step, &last, last.output.as_ref());
            }
            // A loop's iteration that was booked, of a step that is a run now.
            let output = last.output.unwrap_or_else(|| value_ref(None));
            return self.complete(step, output, None);
        }
        let asked = intent_id(def, &step.step_id, step.attempt);
        if is_void {
            self.leave_is_void(def, step);
        } else if self.d.state().intent_ids.has(&asked) {
            self.allowed(def, step);
        } else {
            self.start_child(def, step);
        }
    }

    /// Whether something the step began is still to come: a call, a child, an
    /// answer or a time. An input is not, for any may come or none.
    pub(super) fn is_under_way(&self, step: &StepView) -> bool {
        let (state, id) = (self.d.state(), &step.step_id);
        let mut kinds = ISSUERS.iter().copied().flatten();
        kinds.any(|kind| {
            let intent = intent_of(kind, id, step.attempt);
            state.in_flight_intent(&intent).is_some()
        }) || !self.gates_of(id).is_empty()
            || (state.children.values()).any(|child| is_live_child_of(child, id))
            || self.waits(id)
    }

    /// Fails a step begun as one kind under another version, and under this
    /// one of a kind that nothing it waited for settles.
    pub(super) fn fail_of_another_kind(&mut self, def: &Step, step: &StepView) {
        let message = format!(
            "step {}: it was begun as another kind of step, and nothing it waited for settles it",
            step.step_id
        );
        self.fail(def, step, Failure::new(CHANGED, message), true);
    }
}
