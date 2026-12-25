//! What a decision has to know of a run's steps, read from its log once and
//! then kept up to date: a run of many steps is decided on as often, and
//! would cost their square if each decision read them all again.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use serde_json::Value;

use super::format::{attempt_of, undo_id, undone_by, Held, NAME, STOP_STEP};
use super::record::Record;
use crate::event::{Failure, Id};
use crate::readers::spawn_order;
use crate::state::views::{StepPhase, StepView};
use crate::state::{IdSet, RunState};

/// Where a step stands among others: the function's in the order begun, then
/// the undos, that of the step begun last first, and that of one that cannot
/// be read after them. Last is what cannot be read itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Place {
    Own(u64),
    Undo(Reverse<u64>),
    UndoOfUnread,
    Unread,
}

/// Whether the step is the function's own, by its id: its record may be one
/// that cannot be read.
fn is_functions(step: &str) -> bool {
    step != STOP_STEP && undone_by(step).is_none()
}

/// Whether the step's output was erased: its text is then the empty one, which
/// no ref is.
pub(super) fn is_erased(step: &StepView) -> bool {
    let output = step.output.as_ref();
    output.is_some_and(|output| output.reference.is_empty())
}

pub(super) struct Known {
    pub held: Held,
    /// The function's steps, in the order begun.
    pub begun: Vec<Id>,
    /// Shared with a function that is run again, until it is where it was.
    records: Arc<Records>,
    /// Those that cannot be read.
    pub unread: BTreeSet<Id>,
    /// Those of the function's whose output was erased.
    erased: BTreeSet<Id>,
    /// The steps not settled, in their order.
    pub working: BTreeMap<(Place, Id), Option<Arc<Record>>>,
    /// Those of them that await the undo of a step, by that step.
    awaiting: HashMap<String, BTreeSet<(Place, Id)>>,
    /// The calls that have no outcome yet, by their step, each the attempt's.
    /// Those this decision makes are among them: a step let go in the
    /// decision that began it is still answered.
    calls: HashMap<String, BTreeSet<u64>>,
    /// The children of each step, in the order spawned.
    children: HashMap<Id, Vec<Id>>,
    /// The timers set and not cleared, fired or not: a state is not searched
    /// for one that is not there.
    timers: HashSet<Id>,
    /// Nothing of the run was known before this decision.
    pub is_new: bool,
    /// How many of the steps begun last need no look for an undo any more:
    /// once the function is over, what is owed is.
    pub undone: usize,
    /// The step that settled last, an undo and one let go aside: the function
    /// was handed it.
    last: Option<Id>,
}

impl Known {
    pub fn of(state: &RunState) -> Result<Self, Failure> {
        let mut known = Self {
            held: Held::of(state)?,
            begun: Vec::new(),
            records: Arc::new(Records::with_capacity(state.steps.len())),
            unread: BTreeSet::new(),
            erased: BTreeSet::new(),
            working: BTreeMap::new(),
            awaiting: HashMap::new(),
            calls: HashMap::new(),
            children: HashMap::new(),
            timers: HashSet::new(),
            is_new: true,
            undone: 0,
            last: None,
        };
        let mut begun = Vec::new();
        for (id, step) in &state.steps {
            known.read(step);
            if let Some(n) = known.record(id).and_then(|record| record.n) {
                begun.push((n, id.clone()));
            }
        }
        begun.sort_unstable();
        known.begun = begun.into_iter().map(|(_, id)| id).collect();
        let mut steps: Vec<&StepView> = state.steps.values().collect();
        steps.sort_by_key(|step| step.settled_seq);
        for step in steps {
            known.moved(step);
        }
        for call in state.in_flight.iter() {
            known.calls(&call.intent().intent_id);
        }
        for child in spawn_order(state) {
            if let Some(step) = &child.step_id {
                known.spawns(step, &child.child_run_id);
            }
        }
        known.timers = state.timers.iter().map(|t| t.timer_id.clone()).collect();
        Ok(known)
    }

    fn read(&mut self, step: &StepView) {
        let record = step.input.as_ref();
        let record = record.and_then(|input| Record::of(&step.step_id, input));
        let record = record.map(Arc::new);
        if record.is_none() {
            self.unread.insert(step.step_id.clone());
        }
        if is_erased(step) && is_functions(&step.step_id) {
            self.erased.insert(step.step_id.clone());
        }
        self.records_mut().insert(step.step_id.clone(), record);
    }

    fn records_mut(&mut self) -> &mut Records {
        Arc::make_mut(&mut self.records)
    }

    pub fn records(&self) -> Arc<Records> {
        self.records.clone()
    }

    /// The first step, by its id, that a function cannot be run on past: it
    /// cannot be read, or what it gave is there no more to be handed on.
    pub fn missing(&self) -> Option<&Id> {
        let both = [&self.unread, &self.erased].into_iter();
        both.filter_map(BTreeSet::first).min()
    }

    /// What the step asks for, where that can be read.
    pub fn record(&self, step: &str) -> Option<&Arc<Record>> {
        self.records.get(step)?.as_ref()
    }

    /// A step is begun as this asks.
    pub fn begins(&mut self, step: &Id, record: Arc<Record>) {
        if record.n.is_some() {
            self.begun.push(step.clone());
        }
        self.records_mut().insert(step.clone(), Some(record));
    }

    pub fn place(&self, step: &str) -> Place {
        let n = |step: &str| self.record(step).and_then(|record| record.n);
        match (self.record(step), undone_by(step).and_then(n)) {
            (None, _) => Place::Unread,
            (Some(record), undone) => match (record.n, undone) {
                (Some(n), _) => Place::Own(n),
                (None, Some(n)) => Place::Undo(Reverse(n)),
                (None, None) => Place::UndoOfUnread,
            },
        }
    }

    /// A call of the step's is made.
    pub fn calls(&mut self, call: &str) {
        if let Some((step, nth)) = attempt_of(call) {
            self.calls.entry(step.into()).or_default().insert(nth);
        }
    }

    /// The call has its outcome.
    pub fn is_answered(&mut self, call: &str) {
        let Some((step, nth)) = attempt_of(call) else {
            return;
        };
        if let Some(calls) = self.calls.get_mut(step) {
            calls.remove(&nth);
        }
    }

    /// Whether a call of the step's first so many attempts has none yet.
    pub fn has_calls(&self, step: &str, attempts: u64) -> bool {
        let calls = self.calls.get(step);
        calls.is_some_and(|calls| calls.range(1..=attempts.max(1)).next().is_some())
    }

    /// A child is started for the step.
    pub fn spawns(&mut self, step: &Id, child: &Id) {
        let children = self.children.entry(step.clone()).or_default();
        children.push(child.clone());
    }

    /// The children of the step's attempts, in the order spawned.
    pub fn children(&self, step: &str) -> &[Id] {
        self.children.get(step).map_or(&[], Vec::as_slice)
    }

    pub fn sets_timer(&mut self, timer: &Id) {
        self.timers.insert(timer.clone());
    }

    pub fn has_timer(&self, timer: &str) -> bool {
        self.timers.contains(timer)
    }

    pub fn clears_timer(&mut self, timer: &str) {
        self.timers.remove(timer);
    }

    /// The steps at work that await the undo of this one, in the order begun.
    pub fn awaiting(&self, undone: &str) -> impl ExactSizeIterator<Item = &Id> {
        static NONE: BTreeSet<(Place, Id)> = BTreeSet::new();
        let awaiting = self.awaiting.get(undone).unwrap_or(&NONE);
        awaiting.iter().map(|(_, id)| id)
    }

    /// Whether no step but this one awaits the undo.
    pub fn is_alone_awaiting(&self, step: &Id, undone: &str) -> bool {
        let mut awaiting = self.awaiting(undone);
        awaiting.len() <= 1 && awaiting.all(|other| other == step)
    }

    /// The steps the undo of which is awaited, in the order it first was.
    pub fn awaited(&self) -> Vec<String> {
        let first = |(undone, by): (&String, &BTreeSet<_>)| {
            let first: Option<(Place, Id)> = by.first().cloned();
            (first, undone.clone())
        };
        let mut awaited: Vec<_> = self.awaiting.iter().map(first).collect();
        awaited.sort_unstable();
        awaited.into_iter().map(|(_, undone)| undone).collect()
    }

    /// The step stands as `step` has it now.
    pub fn moved(&mut self, step: &StepView) {
        let id = &step.step_id;
        let key = (self.place(id), id.clone());
        let record = self.record(id).cloned();
        let undone = record.as_ref().and_then(|record| record.what.undoes());
        if let Some(undone) = undone {
            let is_running = step.phase == StepPhase::Running;
            if is_running {
                let awaiting = self.awaiting.entry(undone.into()).or_default();
                awaiting.insert(key.clone());
            } else if let Some(awaiting) = self.awaiting.get_mut(undone) {
                awaiting.remove(&key);
                if awaiting.is_empty() {
                    self.awaiting.remove(undone);
                }
            }
        }
        if step.phase.is_settled() {
            if step.phase != StepPhase::Cancelled && is_functions(id) {
                self.last = Some(id.clone());
            }
            self.working.remove(&key);
            return;
        }
        self.working.insert(key, record);
    }

    /// Whether the function began the step.
    pub fn is_own(&self, step: &str) -> bool {
        self.record(step).is_some_and(|record| record.n.is_some())
    }

    /// The `settledSeq` of the step that settled last.
    pub fn last_settled(&self, state: &RunState) -> u64 {
        let last = self.last.as_ref().and_then(|step| state.steps.get(step));
        last.and_then(|step| step.settled_seq).unwrap_or_default()
    }

    /// The function's step that settled last.
    pub fn last(&self) -> Option<&Id> {
        self.last.as_ref()
    }

    /// The steps not settled that cannot be read, by their ids.
    pub fn open_unread(&self) -> Vec<Id> {
        let open = self.working.keys().rev();
        let unread = open.take_while(|(place, _)| *place == Place::Unread);
        let mut unread: Vec<Id> = unread.map(|(_, id)| id.clone()).collect();
        unread.reverse();
        unread
    }

    /// The steps not settled, in their order.
    pub fn open(&self) -> Vec<Id> {
        self.working.keys().map(|(_, id)| id.clone()).collect()
    }
}

/// What each step of a log asks for, or `None` where that cannot be read.
pub(super) type Records = HashMap<Id, Option<Arc<Record>>>;

/// How a step stood that a decision had a part in.
fn is_as_left(state: &RunState, left: &StepView) -> bool {
    let Some(now) = state.steps.get(&left.step_id) else {
        return false;
    };
    // The timer of an attempt may be what the run now hears of.
    let phase = match now.phase {
        StepPhase::Pending => StepPhase::Scheduled,
        phase => phase,
    };
    phase == left.phase
        && now.attempt == left.attempt
        && now.input == left.input
        && now.output == left.output
        && now.error == left.error
}

/// How a decision left a run, by which the next one tells whether what was
/// kept still holds.
pub(super) struct Left {
    started: Option<Id>,
    /// The seq the next cause is to have.
    next: u64,
    /// The ids the log had used by then. A state that goes on from the one
    /// decided on shares their list.
    inputs: IdSet,
    intents: IdSet,
    /// The steps it began, settled or let go, in the order it did.
    steps: Vec<StepView>,
    /// What it wrote of the module, by the event's name.
    notes: Vec<(String, Value)>,
}

impl Left {
    /// `before` is how the run stood before the decision, `after` how its
    /// `commands` leave it.
    pub fn new(
        before: &RunState,
        commands: usize,
        after: &RunState,
        touched: &[Id],
        notes: Vec<(String, Value)>,
    ) -> Self {
        let mut steps: Vec<StepView> = (touched.iter())
            .filter_map(|step| after.steps.get(step).cloned())
            .collect();
        steps.sort_by_key(|step| step.settled_seq);
        Self {
            started: before.status.started_id.clone(),
            next: before.head + commands as u64 + 1,
            inputs: before.input_ids.clone(),
            intents: before.intent_ids.clone(),
            steps,
            notes,
        }
    }

    /// Whether the log goes on from there with one cause and nothing else.
    /// What was decided may never have been written, and another have decided
    /// in its place.
    pub fn is_followed_by(&self, state: &RunState) -> bool {
        self.started == state.status.started_id
            && self.next == state.head
            && state.input_ids.goes_on_from(&self.inputs)
            && state.intent_ids.goes_on_from(&self.intents)
            && self.steps.iter().all(|left| is_as_left(state, left))
            && self.settled_in_order(state)
            && self.is_noted(state)
    }

    fn settled_in_order(&self, state: &RunState) -> bool {
        let steps = self.steps.iter();
        let settled = steps.filter(|step| step.settled_seq.is_some());
        settled.is_sorted_by_key(|left| {
            let now = state.steps.get(&left.step_id);
            now.and_then(|now| now.settled_seq)
        })
    }

    fn is_noted(&self, state: &RunState) -> bool {
        let Some(module) = state.modules.get(NAME) else {
            return self.notes.is_empty();
        };
        let mut seen: HashMap<&str, usize> = HashMap::new();
        self.notes.iter().rev().all(|(name, data)| {
            let nth = seen.entry(name).or_default();
            *nth += 1;
            let held = module.state[name].as_array();
            held.is_some_and(|held| held.iter().rev().nth(*nth - 1) == Some(data))
        })
    }
}

impl Known {
    /// Whether the step's undo was begun.
    pub fn is_undo_begun(&self, step: &str) -> bool {
        self.records.contains_key(undo_id(step).as_str())
    }
}
