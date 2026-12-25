//! What starts next, and when the run ends.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::{context, is_live, ordered, step_id, wait_timer, Decide};
use crate::director::Command;
use crate::document::{racer_ids, step_field};
use crate::document::{Selector, Step, StepKind};
use crate::event::decision::StepBy;
use crate::event::{Decision, Failure, Id};
use crate::json::stringify;
use crate::refs::{json_ref, ref_value};
use crate::state::{StepPhase, StepView};

/// Why an item or a racer failed, as the failure of the step it is `named` in.
fn failure_of(step: &StepView, named: &str) -> Failure {
    let error = step.error.clone();
    let mut error = error.unwrap_or_else(|| Failure::new("failed", "it failed"));
    error.message = format!("{named} failed: {}", error.message);
    error
}

/// What a step `id` comes after is to it.
#[derive(Clone, Copy, PartialEq)]
enum Standing {
    /// It completed, or routed its failure here.
    Done,
    /// Skipped, or routed elsewhere.
    Absent,
    /// Still to come.
    Open,
}

/// What becomes of a step that has not started.
enum Fate {
    Start,
    Wait,
    Skip(String),
}

// What starts, and when the run ends.
impl Decide<'_> {
    fn standing(&self, id: &str, dep: &str) -> Standing {
        match self.view(dep) {
            Some(step) => match step.phase {
                StepPhase::Completed => Standing::Done,
                StepPhase::Routed if step.routed_to.as_deref() == Some(id) => Standing::Done,
                StepPhase::Routed | StepPhase::Skipped => Standing::Absent,
                _ => Standing::Open,
            },
            None => Standing::Open,
        }
    }

    /// Whether `dep` is lost to a failure: it failed and routed elsewhere,
    /// or was skipped by a step that was lost.
    fn lost(&self, id: &str, dep: &str) -> bool {
        let mut next = self.view(dep);
        while let Some(step) = next {
            match (step.phase, &step.by) {
                (StepPhase::Routed, _) => return step.routed_to.as_deref() != Some(id),
                (StepPhase::Skipped, Some(by)) => next = self.view(by),
                _ => return false,
            }
        }
        false
    }

    /// The steps a selector reads that have no value.
    fn lacking(&self, selector: &Selector) -> Vec<String> {
        let has = |id: &str, field: &str| {
            let phase = self.phase(id);
            match field {
                "output" => phase == Some(StepPhase::Completed),
                "error" => matches!(phase, Some(StepPhase::Routed | StepPhase::Failed)),
                _ => !matches!(phase, None | Some(StepPhase::Skipped)),
            }
        };
        let paths = selector.lacking(&has).into_iter();
        paths
            .filter_map(|path| step_field(path).map(|(id, _)| id))
            .collect()
    }

    fn fate(&self, id: &str, step: &Step) -> Fate {
        let at = |dep: &str| self.standing(id, dep);
        if step.after.iter().any(|dep| at(dep) == Standing::Open) {
            return Fate::Wait;
        }
        let gone = |dep: &str| self.lost(id, dep);
        let lack: Vec<String> = step
            .selectors()
            .into_iter()
            .flat_map(|one| self.lacking(one))
            .collect();
        if let Some(first) = lack.first() {
            let by = lack.iter().find(|dep| gone(dep)).unwrap_or(first);
            return Fate::Skip(by.clone());
        }
        let only = step.after_only();
        if let Some(away) = only.iter().find(|dep| gone(dep)) {
            return Fate::Skip((*away).into());
        }
        if let Some(first) = only.first() {
            if !only.iter().any(|dep| at(dep) == Standing::Done) {
                return Fate::Skip((*first).into());
            }
        }
        let routes = self.flow.sources(id);
        let Some(first) = routes.first() else {
            return Fate::Start;
        };
        let here = |source: &&str| {
            let step = self.view(source);
            step.is_some_and(|step| step.routed_to.as_deref() == Some(id))
        };
        if routes.iter().any(here) {
            return Fate::Start;
        }
        if routes.iter().any(|source| at(source) == Standing::Open) {
            return Fate::Wait;
        }
        Fate::Skip((*first).into())
    }

    fn skip(&mut self, id: &str, by: Option<&str>) {
        let mut skipped = StepBy::new(step_id(id));
        skipped.by = by.map(step_id);
        self.d.append(Decision::StepSkipped(skipped));
    }

    fn consider(&mut self, id: &str) {
        let flow = self.flow;
        let Some(step) = flow.step(id) else {
            return;
        };
        match self.fate(id, step) {
            Fate::Wait => return,
            Fate::Skip(by) => return self.skip(id, Some(&by)),
            Fate::Start => {}
        }
        let Some(when) = &step.when else {
            return self.start(id, None);
        };
        let why = match self.evaluate(when) {
            Ok(Some(Value::Bool(true))) => return self.start(id, None),
            Ok(Some(Value::Bool(false))) => return self.skip(id, None),
            Ok(value) => {
                let got = stringify(&value.unwrap_or_default());
                format!("its when must read true or false, got {got}")
            }
            Err(why) => format!("its when did not resolve: {why}"),
        };
        let message = format!("step {id}: {why}");
        self.start(id, Some(Failure::new("invalid-when", message)));
    }

    /// Starts items in order, at most `limit` live at once and none once more
    /// failed than the map tolerates.
    fn start_items(&mut self, ids: &[String], limit: usize, tolerate: usize) {
        for item in ids {
            match self.phase(item) {
                Some(StepPhase::Pending) => self.start(item, None),
                Some(_) => {}
                None => {
                    let phases = || ids.iter().filter_map(|id| self.phase(id));
                    let failed = phases().filter(|p| *p == StepPhase::Failed).count();
                    let live = phases().filter(|p| is_live(*p)).count();
                    if failed > tolerate || live >= limit {
                        break;
                    }
                    self.start(item, None);
                }
            }
        }
    }

    /// Starts the items that may start, and settles the map once none is live.
    fn fill_map(&mut self, id: &str) {
        let flow = self.flow;
        let (Some(map), Some(step)) = (flow.step(id), self.running(id)) else {
            return;
        };
        let StepKind::Map {
            concurrency,
            tolerate,
            ..
        } = &map.kind
        else {
            return;
        };
        // Begun as another kind: what it issued settles it.
        if self.is_under_way(&step) {
            return;
        }
        let ids = self.item_ids(id);
        let within = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
        let limit = concurrency.map_or(ids.len(), within);
        let tolerate = tolerate.map_or(0, within);
        self.start_items(&ids, limit, tolerate);
        let items: Vec<Option<StepView>> = ids.iter().map(|id| self.view(id).cloned()).collect();
        if items.iter().flatten().any(|item| is_live(item.phase)) {
            return;
        }
        let failed: Vec<&StepView> = items
            .iter()
            .flatten()
            .filter(|item| item.phase == StepPhase::Failed)
            .collect();
        if let (Some(first), true) = (failed.first(), failed.len() > tolerate) {
            let error = failure_of(first, &format!("step {id}: item {}", first.step_id));
            return self.fail(map, &step, error, true);
        }
        if items.iter().any(Option::is_none) {
            return;
        }
        let outputs = items
            .iter()
            .flatten()
            .map(|item| item.output.as_ref().map(ref_value).unwrap_or_default());
        self.complete(&step, json_ref(&outputs.collect()), None);
    }

    /// The racer of these that decided their race: the first to settle for
    /// good, which is the first in the log when several did while the run was
    /// parked.
    pub(super) fn decider(&self, racers: &[String]) -> Option<&StepView> {
        let views = racers.iter().filter_map(|id| self.view(id));
        views
            .filter(|step| matches!(step.phase, StepPhase::Completed | StepPhase::Failed))
            .min_by_key(|step| step.settled_seq)
    }

    /// Starts the racers that wait, then those that act unless one of the
    /// first settled as it started. The first to settle for good decides
    /// the race, and every other is stopped.
    fn fill_race(&mut self, id: &str) {
        let flow = self.flow;
        let (Some(race), Some(step)) = (flow.step(id), self.running(id)) else {
            return;
        };
        // Begun as another kind: what it issued settles it.
        if !matches!(race.kind, StepKind::Race(_)) || self.is_under_way(&step) {
            return;
        }
        let ids = racer_ids(id, race);
        let waits = |racer: &String| {
            let kind = self.step(racer).map(|racer| racer.kind.name());
            matches!(kind, Some("receive" | "wait"))
        };
        let (mut order, acting): (Vec<String>, Vec<String>) = ids.iter().cloned().partition(waits);
        order.extend(acting);
        for racer in &order {
            if self.decider(&ids).is_some() {
                break;
            }
            if matches!(self.phase(racer), None | Some(StepPhase::Pending)) {
                self.start(racer, None);
            }
        }
        let Some(won) = self.decider(&ids).cloned() else {
            return;
        };
        for racer in ids.iter().filter(|racer| **racer != *won.step_id) {
            self.stop(racer, &won.step_id);
        }
        let name = &won.step_id[id.len() + 1..];
        if won.phase == StepPhase::Completed {
            let output = won.output.as_ref().map(ref_value).unwrap_or_default();
            let done = [("winner", &json!(name)), ("output", &output)];
            return self.complete(&step, ordered(&done), None);
        }
        let error = failure_of(&won, &format!("step {id}: racer {name}"));
        self.fail(race, &step, error, true);
    }

    /// A loser is stopped by the winner.
    fn stop(&mut self, id: &str, by: &Id) {
        let Some(racer) = self.view(id).cloned() else {
            return self.skip(id, Some(by));
        };
        if !is_live(racer.phase) {
            return;
        }
        self.let_go(id);
        self.drop_deadline(&racer);
        self.d.clear_timer(&wait_timer(id));
        if let Some(timer) = &racer.timer_id {
            self.d.clear_timer(timer);
        }
        let mut stopped = StepBy::new(racer.step_id);
        stopped.by = Some(by.clone());
        self.d.append(Decision::CancelPropagated(stopped));
    }

    /// Starts, skips and fills whatever is ready, again while that readies
    /// more, all within this one decision; then ends the run if nothing can
    /// move.
    pub(super) fn schedule(&mut self) {
        if self.held || self.d.has_ended() || self.d.state().status.cancel_requested.is_some() {
            return;
        }
        loop {
            let before = self.d.commands().len();
            for id in self.flow.ids() {
                match self.phase(id) {
                    Some(StepPhase::Pending) => self.start(id, None),
                    Some(_) => {}
                    None => self.consider(id),
                }
                self.fill_map(id);
                self.fill_race(id);
            }
            if self.d.commands().len() == before {
                break;
            }
        }
        self.finish();
    }

    /// The first step, in step-id order, whose failure fails the run. One
    /// that ran as a compensation is not among them, so a compensation that
    /// fails never replaces the error it compensates for.
    fn failing(&self, views: &[StepView]) -> Option<StepView> {
        let compensated = |step: &StepView| {
            let def = self.flow.step(&step.step_id);
            step.phase == StepPhase::Routed && def.is_some_and(|def| def.compensate.is_some())
        };
        let compensations: HashSet<&Id> = (views.iter().filter(|step| compensated(step)))
            .filter_map(|step| step.routed_to.as_ref())
            .collect();
        let unhandled = |step: &StepView| {
            let to = step.routed_to.as_deref().unwrap_or_default();
            step.phase == StepPhase::Routed
                && match self.phase(to) {
                    // Of another version, and it never began.
                    None => self.flow.step(to).is_none(),
                    Some(phase) => phase == StepPhase::Skipped,
                }
        };
        let fails = |step: &&StepView| {
            !compensations.contains(&step.step_id)
                && (step.phase == StepPhase::Failed || compensated(step) || unhandled(step))
        };
        views.iter().find(fails).cloned()
    }

    fn finish(&mut self) {
        let views: Vec<StepView> = self
            .flow
            .ids()
            .iter()
            .filter_map(|id| self.view(id).cloned())
            .collect();
        if views.iter().any(|step| is_live(step.phase)) {
            return;
        }
        if let Some(failed) = self.failing(&views) {
            let error = failed.error.unwrap_or_else(|| Failure {
                code: None,
                ..Failure::new("", format!("step {}: failed", failed.step_id))
            });
            return self.d.fail(error);
        }
        let output = match &self.flow.output {
            None => {
                let done = views.iter();
                let done = done.filter(|step| step.phase == StepPhase::Completed);
                let done = done.map(|step| {
                    let output = step.output.as_ref().map(ref_value).unwrap_or_default();
                    (step.step_id.to_string(), output)
                });
                json_ref(&Value::Object(done.collect()))
            }
            Some(output) => match self.evaluate(output) {
                Ok(_) => context(self.d.state()).written(output),
                Err(why) => {
                    let message = format!(
                        "workflow {}: its output did not resolve: {why}{}",
                        self.flow.id,
                        self.skipped_why(output)
                    );
                    return self.d.fail(Failure::new("invalid-output", message));
                }
            },
        };
        let output = Some(output);
        self.d.push(Command::Complete { output });
    }

    /// Why the first step the output reads and has no value from was
    /// skipped.
    fn skipped_why(&self, output: &Selector) -> String {
        let lacking = self.lacking(output);
        let mut skipped = lacking.iter().filter_map(|id| self.view(id));
        match skipped.find(|step| step.phase == StepPhase::Skipped) {
            None => String::new(),
            Some(step) => match &step.by {
                None => format!(": {} was skipped because its when read false", step.step_id),
                Some(by) => format!(": {} was skipped by {by}", step.step_id),
            },
        }
    }

    /// Cancellation is decided once and may only record: every step not yet
    /// settled is marked, in step-id order.
    pub(super) fn cancel(&mut self) {
        let steps = self.d.state().steps.clone();
        for (id, _) in steps.iter().filter(|(_, step)| is_live(step.phase)) {
            let cancelled = StepBy::new(id.clone());
            self.d.append(Decision::CancelPropagated(cancelled));
        }
    }
}
