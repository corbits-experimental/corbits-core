//! Which steps are sure to have completed once a run completes, worked out
//! from the definition alone.

use std::cell::{OnceCell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use serde_json::Value;

use crate::flow::Flow;
use crate::order::{order, ById};
use crate::selector::{step_field, Selector};
use crate::step::Step;

/// The text two values of one kind share when they are the same to a reader
/// of JSON: `1.0` is `1`.
fn stringify(value: &Value) -> String {
    match value.as_f64().filter(|n| n.fract() == 0.0) {
        Some(whole) => format!("{whole}"),
        None => value.to_string(),
    }
}

/// One thing true whenever a step started or completed: a path a `when`
/// compared with a literal (key `=<path>`), or how a step settled (key
/// `#<step>`). `via` is the step it was read through.
#[derive(Clone)]
struct Fact {
    value: Rc<str>,
    why: Rc<str>,
    via: Option<Rc<str>>,
}

impl Fact {
    fn new(value: &str, why: String, via: Option<&str>) -> Self {
        let (value, why) = (value.into(), why.into());
        let via = via.map(Into::into);
        Self { value, why, via }
    }

    /// The same, read through `via`.
    fn through(&self, via: Option<&Rc<str>>) -> Self {
        let (value, why) = (self.value.clone(), self.why.clone());
        let via = via.cloned();
        Self { value, why, via }
    }
}

#[derive(Clone, Default)]
struct Held {
    /// In the order they were met.
    facts: Vec<(Rc<str>, Fact)>,
    /// Where each is in `facts`: a long chain's last step holds a fact of
    /// every step before it.
    places: HashMap<Rc<str>, usize>,
    /// Two facts that cannot both hold, and whether they first met here.
    clash: Option<(String, bool)>,
}

impl Held {
    fn get(&self, name: &str) -> Option<&Fact> {
        self.places.get(name).map(|at| &self.facts[*at].1)
    }

    fn add(&mut self, name: Rc<str>, next: Fact) {
        let Some(had) = self.get(&name) else {
            self.places.insert(name.clone(), self.facts.len());
            return self.facts.push((name, next));
        };
        if had.value == next.value || self.clash.is_some() {
            return;
        }
        let apart = matches!((&had.via, &next.via), (Some(a), Some(b)) if a != b);
        let hint = if apart {
            "; read steps that exclude each other through firstOf"
        } else {
            ""
        };
        self.clash = Some((format!("{}, and {}{hint}", had.why, next.why), true));
    }

    /// Holds `next` in place of what `name` was, as the last one met.
    fn put(&mut self, name: Rc<str>, next: Fact) {
        if self.places.contains_key(&name) {
            self.facts.retain(|(held, _)| *held != name);
            let places = self.facts.iter().enumerate();
            self.places = places.map(|(at, (held, _))| (held.clone(), at)).collect();
        }
        self.places.insert(name.clone(), self.facts.len());
        self.facts.push((name, next));
    }

    fn merge(&mut self, from: &Held, via: Option<&str>) {
        if let (None, Some((clash, _))) = (&self.clash, &from.clash) {
            self.clash = Some((clash.clone(), false));
        }
        let via = via.map(Rc::from);
        for (name, fact) in &from.facts {
            self.add(name.clone(), fact.through(via.as_ref()));
        }
    }
}

/// The fact a `when` states, if it compares one path with a plain literal;
/// a bare path reads true.
fn when_fact(id: &str, when: &Selector) -> Option<(String, Fact)> {
    let yes = Value::Bool(true);
    let (path, value) = match when {
        Selector::From(path) => (path.as_str(), &yes),
        other => other.comparison()?,
    };
    if value.is_array() || value.is_object() {
        return None;
    }
    let value = stringify(value);
    let why = format!("{id} runs only when {path} is {value}");
    Some((format!("={path}"), Fact::new(&value, why, None)))
}

/// The paths a selector reads that have no value once `done` completed: a
/// step's error is never sure to have one.
pub(crate) fn absent<'a>(selector: &'a Selector, done: &dyn Fn(&str) -> bool) -> Vec<&'a str> {
    selector.lacking(&|id, field| field != "error" && done(id))
}

/// Why a step may be missing: what there is to say of it, and the step before
/// it whose own reason goes on from there.
struct Why {
    said: String,
    from: Option<String>,
}

impl Why {
    fn own(said: String) -> Self {
        Self { said, from: None }
    }

    fn through(said: String, from: &str) -> Self {
        let from = Some(from.to_owned());
        Self { said, from }
    }
}

type Whys<'a> = HashMap<&'a str, Why>;

/// Asked only of steps that wait on each other in no cycle.
///
/// What is asked of a step asks the same of those before it. The answers are
/// kept, and every step is asked in order, so no question goes back further
/// than a step or two.
pub(crate) struct Presence<'a> {
    flow: &'a Flow,
    by_id: ById<'a>,
    /// Each step after all it waits on.
    order: Vec<&'a str>,
    held: RefCell<HashMap<(String, bool), Rc<Held>>>,
    always: RefCell<BTreeMap<String, bool>>,
    kept: RefCell<BTreeMap<String, bool>>,
    keeps: RefCell<BTreeMap<String, bool>>,
    unsure: OnceCell<Whys<'a>>,
    skipped: OnceCell<Whys<'a>>,
}

impl<'a> Presence<'a> {
    pub(crate) fn new(flow: &'a Flow) -> Self {
        let by_id = ById::new(flow);
        let presence = Self {
            flow,
            order: order(flow, &by_id).unwrap_or_default(),
            by_id,
            held: RefCell::default(),
            always: RefCell::default(),
            kept: RefCell::default(),
            keeps: RefCell::default(),
            unsure: OnceCell::new(),
            skipped: OnceCell::new(),
        };
        for id in &presence.order {
            presence.keeps(id);
            presence.kept(id);
            presence.always(id);
        }
        presence
    }

    /// Every step that no run can run for a reason of its own, and why.
    pub(crate) fn cannot_run(&self) -> Vec<(&'a str, String)> {
        self.hold_all();
        let steps = self.flow.steps.iter();
        let clash = steps.filter_map(|(id, _)| {
            let held = self.holds(id, true);
            let (clash, own) = held.clash.clone()?;
            own.then_some((id.as_str(), clash))
        });
        clash.collect()
    }

    /// Has what holds of every step at hand.
    fn hold_all(&self) {
        for id in &self.order {
            self.holds(id, true);
        }
    }

    /// What holds whenever `id` started, and, when `completed`, its own
    /// `when` too.
    fn holds(&self, id: &str, completed: bool) -> Rc<Held> {
        let key = (id.to_owned(), completed);
        if let Some(held) = self.held.borrow().get(&key) {
            return held.clone();
        }
        let held = Rc::new(self.work_out(id, completed));
        self.held.borrow_mut().insert(key, held.clone());
        held
    }

    fn work_out(&self, id: &str, completed: bool) -> Held {
        let mut held = Held::default();
        let Some(step) = self.by_id.step(id) else {
            return held;
        };
        let own = step.when.as_ref().filter(|_| completed);
        if let Some((name, fact)) = own.and_then(|when| when_fact(id, when)) {
            held.add(name.into(), fact);
        }
        for path in step.selectors().into_iter().flat_map(Selector::required) {
            let Some((other, field)) = step_field(path) else {
                continue;
            };
            held.merge(&self.holds(&other, field == "output"), Some(&other));
            let how = match field.as_str() {
                "output" => "completed",
                "error" => "failed",
                _ => continue,
            };
            let why = format!("{id} reads {path}, which {other} has only once it {how}");
            held.add(
                format!("#{other}").into(),
                Fact::new(how, why, Some(&other)),
            );
        }
        // A handler of one step's failure holds what held as that started.
        if let [source] = *self.by_id.sources(id) {
            held.merge(&self.holds(source, false), None);
            let why = format!("{id} handles {source}'s failure");
            held.add(format!("#{source}").into(), Fact::new("failed", why, None));
        }
        for (name, fact) in self.shared(id) {
            held.add(name, fact.through(None));
        }
        held
    }

    /// The facts every step `id` only comes after agrees on.
    fn shared(&self, id: &str) -> Vec<(Rc<str>, Fact)> {
        let only = self.by_id.step(id).map_or_else(Vec::new, Step::after_only);
        let ways: Vec<Held> = only
            .into_iter()
            .map(|dep| {
                let routes = self
                    .by_id
                    .step(dep)
                    .is_some_and(|step| step.route() == Some(id));
                let mut way = (*self.holds(dep, !routes)).clone();
                if !routes {
                    let name = format!("#{dep}");
                    let why = format!("{id} runs only once {dep} completed");
                    way.put(name.into(), Fact::new("completed", why, None));
                }
                way
            })
            .collect();
        let Some((head, rest)) = ways.split_first() else {
            return Vec::new();
        };
        let agreed = |(name, fact): &&(Rc<str>, Fact)| {
            let same = |way: &Held| way.get(name).is_some_and(|other| other.value == fact.value);
            rest.iter().all(same)
        };
        head.facts.iter().filter(agreed).cloned().collect()
    }

    /// Why it is not sure that a completed run completed `id`: from it to the
    /// step that is the cause.
    pub(crate) fn unsure(&self, id: &str) -> Option<String> {
        let all = || self.whys(|step, id, known| self.why_unsure(step, id, known));
        told(self.unsure.get_or_init(all), id)
    }

    fn why_unsure(&self, step: &Step, id: &str, known: &Whys<'a>) -> Option<Why> {
        if step.when.is_some() {
            return Some(Why::own(format!("{id} has a when")));
        }
        if let [source, ..] = *self.by_id.sources(id) {
            let why = format!("{id} runs only once {source} has failed");
            return Some(Why::own(why));
        }
        if let Some(handler) = &step.on_failure {
            let why = format!("{id} may hand its failure to {handler}");
            return Some(Why::own(why));
        }
        if let Some(other) = self.read_of(step, known) {
            return Some(Why::through(format!("{id} reads {other}"), &other));
        }
        let after = step.after_only();
        if let Some(dep) = after.iter().find(|dep| !self.kept(dep)) {
            let why = format!("{id} comes after {dep}, which may be lost to a failure");
            return Some(Why::own(why));
        }
        // One that is sure would do.
        let dep = after.into_iter().find(|dep| known.contains_key(dep))?;
        Some(Why::through(format!("{id} comes after {dep}"), dep))
    }

    /// Why `id` is left out of some runs that complete, when a `when` is sure
    /// to be the cause. One step that comes after several runs once any of
    /// them has, so nothing is said of it.
    pub(crate) fn skipped(&self, id: &str) -> Option<String> {
        let all = || self.whys(|step, id, known| self.why_skipped(step, id, known));
        told(self.skipped.get_or_init(all), id)
    }

    fn why_skipped(&self, step: &Step, id: &str, known: &Whys<'a>) -> Option<Why> {
        if step.when.is_some() {
            return Some(Why::own(format!("{id} has a when")));
        }
        if !self.by_id.sources(id).is_empty() {
            return None;
        }
        if let Some(other) = self.read_of(step, known) {
            return Some(Why::through(format!("{id} reads {other}"), &other));
        }
        let [dep] = step.after_only()[..] else {
            return None;
        };
        let is_known = known.contains_key(dep);
        is_known.then(|| Why::through(format!("{id} comes after {dep}"), dep))
    }

    /// What `why` says of each step that is not always there, told what it
    /// said of those before.
    fn whys(&self, why: impl Fn(&Step, &str, &Whys<'a>) -> Option<Why>) -> Whys<'a> {
        let mut known = Whys::new();
        for id in &self.order {
            let step = self.by_id.step(id).filter(|_| !self.always(id));
            if let Some(why) = step.and_then(|step| why(step, id, &known)) {
                known.insert(id, why);
            }
        }
        known
    }

    /// The first step there is a reason for, among those `step` needs a value
    /// of.
    fn read_of(&self, step: &Step, known: &Whys<'a>) -> Option<String> {
        let read = step.selectors().into_iter();
        let read = read.flat_map(|one| absent(one, &|id| self.always(id)));
        let mut steps = read.filter_map(step_field).map(|(id, _)| id);
        steps.find(|id| known.contains_key(&**id))
    }

    /// Every step `id` comes after, however far back, the nearest first.
    pub(crate) fn before(&self, id: &str) -> Vec<&'a str> {
        let mut all: Vec<&str> = Vec::new();
        let mut met = HashSet::new();
        let direct = |id: &str| self.by_id.step(id).map_or(&[][..], |step| &step.after);
        let mut queue: Vec<&str> = direct(id).iter().map(String::as_str).collect();
        while !queue.is_empty() {
            // One met before is not gone back from again, or each step of two
            // before it would double the walk.
            queue.retain(|id| met.insert(*id));
            all.extend(&queue);
            let next = queue.iter().flat_map(|id| direct(id));
            queue = next.map(String::as_str).collect();
        }
        all
    }

    /// A step every completed run completed: of those it only comes after one
    /// did, and none was lost to a failure.
    pub(crate) fn always(&self, id: &str) -> bool {
        if let Some(known) = self.always.borrow().get(id) {
            return *known;
        }
        let always = self.by_id.step(id).is_some_and(|step| {
            let only = step.after_only();
            step.when.is_none()
                && step.on_failure.is_none()
                && self.by_id.sources(id).is_empty()
                && step
                    .selectors()
                    .into_iter()
                    .all(|one| absent(one, &|id| self.always(id)).is_empty())
                && (only.is_empty() || only.iter().any(|dep| self.always(dep)))
                && only.iter().all(|dep| self.kept(dep))
        });
        self.always.borrow_mut().insert(id.into(), always);
        always
    }

    /// Whether no completed run loses `id` to a failure: it hands its own to
    /// no other step, and no step it waits on was lost, for one skipped by a
    /// lost step is lost too.
    fn kept(&self, id: &str) -> bool {
        if let Some(known) = self.kept.borrow().get(id) {
            return *known;
        }
        let step = self.by_id.step(id);
        let kept = step.is_some_and(|step| step.on_failure.is_none()) && self.keeps(id);
        self.kept.borrow_mut().insert(id.into(), kept);
        kept
    }

    /// A step it handles the failure of either failed, and it ran, or was
    /// itself left out by what that waits on.
    fn keeps(&self, id: &str) -> bool {
        if let Some(known) = self.keeps.borrow().get(id) {
            return *known;
        }
        let after = self.by_id.step(id).map_or(&[][..], |step| &step.after);
        let mut sources = self.by_id.sources(id).iter();
        let keeps =
            after.iter().all(|dep| self.kept(dep)) && sources.all(|source| self.keeps(source));
        self.keeps.borrow_mut().insert(id.into(), keeps);
        keeps
    }

    /// A step that runs only once a step with `compensate` failed: no
    /// completed run ends with it.
    fn compensates(&self, id: &str) -> bool {
        self.holds(id, true).facts.iter().any(|(name, fact)| {
            let step = name.strip_prefix('#').and_then(|id| self.by_id.step(id));
            &*fact.value == "failed" && step.is_some_and(|step| step.compensate.is_some())
        })
    }

    /// The last steps, one of which a completed run completed, each with
    /// what has completed once it has.
    pub(crate) fn output_ways(&self) -> Vec<(String, HashSet<String>)> {
        self.hold_all();
        let steps = &self.flow.steps;
        let named: HashSet<&String> = steps.iter().flat_map(|(_, step)| &step.after).collect();
        let all: Vec<&String> = steps
            .iter()
            .map(|(id, _)| id)
            .filter(|id| self.always(id))
            .collect();
        let last = steps.iter().map(|(id, _)| id);
        let last = last.filter(|id| !named.contains(id) && !self.compensates(id));
        last.map(|last| {
            let mut sure: HashSet<String> = all.iter().map(|id| (*id).clone()).collect();
            sure.insert(last.clone());
            let held = self.holds(last, true);
            let completed = held
                .facts
                .iter()
                .filter(|(_, fact)| &*fact.value == "completed");
            let completed = completed.filter_map(|(name, _)| name.strip_prefix('#'));
            sure.extend(completed.map(ToOwned::to_owned));
            (format!("{last} completed"), sure)
        })
        .collect()
    }
}

/// What was said of `id`, and of each step its reason goes on to.
fn told(whys: &Whys<'_>, id: &str) -> Option<String> {
    let mut said = Vec::new();
    let mut next = whys.get(id);
    while let Some(why) = next {
        said.push(why.said.as_str());
        next = why.from.as_deref().and_then(|from| whys.get(from));
    }
    (!said.is_empty()).then(|| said.join(", and "))
}
