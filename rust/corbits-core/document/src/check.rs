//! What a document is refused for beyond its form: every rule of the stored
//! format's that needs no more than the document.

use crate::order::{order, ById};
use crate::presence::{absent, Presence};
use crate::problem::{hint, part, Problem};
use crate::selector::{split_path, step_field, Segment, Selector};
use crate::step::{inner_at, Address, Placement, Step, StepKind};
use crate::{item_of, racer_ids, Flow};

const PLACEMENT: [&str; 5] = ["after", "input", "onFailure", "compensate", "when"];

/// What places a step in the workflow, of those fields it has.
fn placement(step: &Step) -> Option<&'static str> {
    let has = [
        !step.after.is_empty(),
        step.input.is_some(),
        step.on_failure.is_some(),
        step.compensate.is_some(),
        step.when.is_some(),
    ];
    has.iter().position(|has| *has).map(|at| PLACEMENT[at])
}

/// Whether text is an id of the protocol's.
fn is_id(text: &str) -> bool {
    let fits = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
    (1..=128).contains(&text.len()) && text.bytes().all(fits)
}

const AN_ID: &str = "use 1 to 128 letters, digits, _ and -";

/// Why text is no name, as the protocol's names go.
fn name_problem(text: &str) -> Option<String> {
    let fits = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '/';
    let is = (1..=100).contains(&text.chars().count())
        && text.chars().all(fits)
        && text.split('/').all(|segment| !segment.is_empty());
    (!is).then(|| {
        format!("{text:?} is no name; use lowercase letters, digits and - with single / between")
    })
}

pub(crate) fn at_step(id: &str) -> String {
    format!("/steps/{}", part(id))
}

/// Looks through a whole flow, one kind of question after another: a later
/// one is asked only of a flow the earlier found nothing wrong with.
struct Checker<'a> {
    flow: &'a mut Flow,
    problems: Vec<Problem>,
}

pub(crate) fn check(flow: &mut Flow) -> Vec<Problem> {
    let mut checker = Checker {
        flow,
        problems: Vec::new(),
    };
    let rounds: [fn(&mut Checker<'_>); 5] = [
        |c| c.names(),
        |c| c.order(),
        |c| c.inputs(),
        |c| c.fields(),
        |c| c.presence(),
    ];
    for round in rounds {
        round(&mut checker);
        if !checker.problems.is_empty() {
            break;
        }
    }
    checker.problems
}

impl Checker<'_> {
    fn no(&mut self, code: &'static str, at: impl Into<String>, why: impl Into<String>) {
        self.problems.push(Problem::new(code, at, why));
    }

    fn ids(&self) -> Vec<String> {
        self.flow.steps.iter().map(|(id, _)| id.clone()).collect()
    }

    /// Every name a step or a path says is a step's.
    fn names(&mut self) {
        if let Some(why) = name_problem(&self.flow.id) {
            self.no("id", "/id", format!("its id {why}"));
        }
        if self.flow.steps.is_empty() {
            self.no("not-a-workflow", "/steps", "has no steps");
        }
        let ids = self.ids();
        let steps = self.flow.steps.clone();
        for (id, step) in &steps {
            let (of, at) = (format!("step {id}"), at_step(id));
            if !is_id(id) {
                self.no(
                    "id",
                    &at,
                    format!("{of}: its id is not a protocol id: {AN_ID}"),
                );
            }
            if step.on_failure.is_some() && step.compensate.is_some() {
                let why = format!("{of}: takes onFailure or compensate, not both: with onFailure the named step stands in and the run goes on; with compensate it runs and the run still fails");
                self.no("handlers", format!("{at}/compensate"), why);
            }
            let after = step.after.iter().enumerate();
            let after = after.map(|(n, dep)| ("after", format!("{at}/after/{n}"), dep));
            let route = |field, to: &'static str, at: &str| (field, format!("{at}/{to}"));
            let routes = [
                (
                    route("onFailure", "onFailure", &at),
                    step.on_failure.as_ref(),
                ),
                (
                    route("compensate", "compensate", &at),
                    step.compensate.as_ref(),
                ),
            ];
            let routes = routes
                .into_iter()
                .filter_map(|((field, at), to)| Some((field, at, to?)));
            for (field, at, other) in after.chain(routes) {
                if other == id {
                    self.no("names", at, format!("{of}: {field} names the step itself"));
                } else if !ids.contains(other) {
                    let hint = hint(other, ids.iter().map(String::as_str));
                    let why = format!("{of}: {field} names {other}, which is not a step{hint}");
                    self.no("names", at, why);
                }
            }
            for (at, selector) in step.selectors_at(&at) {
                self.paths(Some(id), &of, &at, selector, &ids);
            }
        }
        if let Some(output) = self.flow.output.clone() {
            self.paths(None, "its output", "/output", &output, &ids);
        }
    }

    /// A path reads the run's input or a step's input, output or error.
    fn paths(
        &mut self,
        own: Option<&str>,
        of: &str,
        at: &str,
        selector: &Selector,
        ids: &[String],
    ) {
        for read in selector.paths_at(at) {
            let path = read.path;
            let segments = split_path(path).unwrap_or_default();
            let key = |at: usize| match segments.get(at) {
                Some(Segment::Key(key)) => key.as_str(),
                _ => "",
            };
            if key(0) == "input" {
                continue;
            }
            let fields = ["input", "output", "error"];
            let why = if key(0) != "steps" || key(1).is_empty() || !fields.contains(&key(2)) {
                let meant = if ids.iter().any(|id| id == key(0)) {
                    format!("; did you mean steps.{}.output?", key(0))
                } else {
                    String::new()
                };
                format!("path {path} reads nothing; a path is input or steps.<id>.input, .output or .error, then keys with dots and indices as [0]{meant}")
            } else if !ids.iter().any(|id| id == key(1)) {
                let hint = hint(key(1), ids.iter().map(String::as_str));
                format!("path {path} names {}, which is not a step{hint}", key(1))
            } else if own == Some(key(1)) {
                format!("path {path} reads the step itself")
            } else {
                continue;
            };
            self.no("path", read.at, format!("{of}: {why}"));
        }
    }

    /// Puts each step after what it reads, and finds no step waiting on
    /// itself.
    fn order(&mut self) {
        let ids: Vec<String> = self.flow.ids().into_iter().map(ToOwned::to_owned).collect();
        for (_, step) in &mut self.flow.steps {
            let named = [std::mem::take(&mut step.after), step.reads()].concat();
            step.after = ids
                .iter()
                .filter(|id| named.contains(id))
                .cloned()
                .collect();
        }
        if let Err(cycle) = order(self.flow, &ById::new(self.flow)) {
            let at = at_step(cycle[0]);
            let why = format!("steps {} wait on each other in a cycle", cycle.join(" -> "));
            self.no("cycle", at, why);
        }
    }

    /// A step after no other reads the run's input, a step after one reads
    /// that step's output, and any other says what it reads.
    fn inputs(&mut self) {
        let mut unsaid = Vec::new();
        for (id, step) in &mut self.flow.steps {
            if step.input.is_some()
                || matches!(step.kind, StepKind::Send { .. } | StepKind::Receive { .. })
            {
                continue;
            }
            step.input = Some(Selector::From(match &step.after[..] {
                [] => "input".to_owned(),
                [one] => format!("steps.{one}.output"),
                more => {
                    unsaid.push((id.clone(), more.join(", ")));
                    continue;
                }
            }));
        }
        for (id, after) in unsaid {
            let why = format!("step {id}: comes after {after} and has no input; give it an input saying what it reads");
            self.no("input", at_step(&id), why);
        }
    }

    fn fields(&mut self) {
        let steps = self.flow.steps.clone();
        for (id, step) in &steps {
            let (of, at) = (format!("step {id}"), at_step(id));
            for (at, selector) in step.selectors_at(&at) {
                self.errors(&of, &at, selector);
                self.winners(&of, &at, selector);
            }
            self.calls(&of, &at, step);
            self.map(id, &at, step);
            self.race(id, &at, step);
        }
        if let Some(output) = self.flow.output.clone() {
            self.winners("its output", "/output", &output);
        }
    }

    /// A step's error is read once it failed and routed.
    fn errors(&mut self, of: &str, at: &str, selector: &Selector) {
        for read in selector
            .paths_at(at)
            .into_iter()
            .filter(|read| read.required)
        {
            let Some((other, field)) = step_field(read.path) else {
                continue;
            };
            let routes = self.flow.step(&other).and_then(Step::route).is_some();
            if field == "error" && !routes {
                let path = read.path;
                let why = format!("{of}: path {path} reads the error of {other}, which has neither onFailure nor compensate; its failure fails the run, so nothing reads it");
                self.no("error-read", read.at, why);
            }
        }
    }

    /// A comparison of a race's winner with a name none of its racers has
    /// would read false on every run.
    fn winners(&mut self, of: &str, at: &str, selector: &Selector) {
        for (at, path, name) in selector.comparisons(at) {
            let race = path.strip_prefix("steps.");
            let race = race.and_then(|rest| rest.strip_suffix(".output.winner"));
            let race = race.unwrap_or_default();
            let Some(StepKind::Race(racers)) = self.flow.step(race).map(|step| &step.kind) else {
                continue;
            };
            let names: Vec<&str> = racers.iter().map(|(name, _)| name.as_str()).collect();
            if name.as_str().is_some_and(|name| names.contains(&name)) {
                continue;
            }
            let why = format!(
                "{of}: steps.{race}.output.winner is never {name}; its racers are {}",
                names.join(", ")
            );
            self.no("winner", at, why);
        }
    }

    /// The tool a step calls is among the workflow's, and where its run goes
    /// can be.
    fn calls(&mut self, of: &str, at: &str, step: &Step) {
        if let (StepKind::Tool(tool), Some(tools)) = (&step.kind, &self.flow.tools) {
            if !tools.contains(tool) {
                let hint = hint(tool, tools.iter().map(String::as_str));
                let why = format!(
                    "{of}: names unknown tool {tool}; the workflow's tools are {}{hint}",
                    tools.join(", ")
                );
                self.no("tool", format!("{at}/tool"), why);
            }
        }
        let Some((director, Placement { pool, .. })) = step.child() else {
            return;
        };
        let kind = step.kind.name();
        let halves = [
            ("pool", "pool", pool.as_ref()),
            (kind, "ref", Some(director)),
        ];
        for (field, word, address) in halves {
            let names = match address {
                Some(Address::Name(name)) => std::slice::from_ref(name),
                Some(Address::Read {
                    among: Some(names), ..
                }) => names,
                _ => continue,
            };
            if let Some(why) = names.iter().find_map(|name| name_problem(name)) {
                self.no(
                    "address",
                    format!("{at}/{field}"),
                    format!("{of}: {word}: {why}"),
                );
            }
        }
    }

    fn map(&mut self, id: &str, at: &str, step: &Step) {
        let StepKind::Map { step: inner, .. } = &step.kind else {
            return;
        };
        let (of, at) = (format!("step {id}"), inner_at(at, None));
        if matches!(inner.kind, StepKind::Race(_) | StepKind::Map { .. }) {
            let why = format!("{of}: a map's step is not a {}", inner.kind.name());
            self.no("kind", &at, why);
        }
        if let Some(field) = placement(inner) {
            let why = format!("{of}: a map's step takes no {field}");
            self.no("placement", format!("{at}/{field}"), why);
        }
        let taken = |other: &String| item_of(other).is_some_and(|(map, _)| map == id);
        if let Some(taken) = self.ids().into_iter().find(taken) {
            let why = format!("{of}: step {taken} has the id of one of its items; rename it");
            self.no("id", at_step(&taken), why);
        }
        self.calls(&format!("{of}: its step"), &at, inner);
    }

    fn race(&mut self, id: &str, at: &str, step: &Step) {
        let StepKind::Race(racers) = &step.kind else {
            return;
        };
        let of = format!("step {id}");
        if racers.len() < 2 {
            self.no(
                "racers",
                format!("{at}/race"),
                format!("{of}: a race has two racers at least"),
            );
        }
        if step.timeout_ms.is_some() {
            let why = format!(
                "{of}: a race takes no timeoutMs; race a wait instead, or give a racer its own"
            );
            self.no("placement", format!("{at}/timeoutMs"), why);
        }
        for (name, racer) in racers {
            let (of, at) = (format!("{of}: racer {name}"), inner_at(at, Some(name)));
            let kind = racer.kind.name();
            if !["run", "tool", "receive", "loop", "wait"].contains(&kind) {
                let why = format!("{of}: a {kind} does not race; a racer is one of run, tool, receive, loop, wait");
                self.no("kind", &at, why);
            }
            if let Some(field) = placement(racer) {
                let why = format!("{of}: a racer takes no {field}; it reads the race's input");
                self.no("placement", format!("{at}/{field}"), why);
            }
            if let Some(why) = self.racer_id(&format!("{id}-{name}")) {
                self.no("id", &at, format!("{of}: {why}"));
            }
            self.calls(&of, &at, racer);
        }
    }

    /// Why a racer's id cannot be.
    fn racer_id(&self, own: &str) -> Option<String> {
        let steps = &self.flow.steps;
        if !is_id(own) {
            return Some(format!("its id {own} is not a protocol id: {AN_ID}"));
        }
        if self.flow.step(own).is_some() {
            return Some(format!("a step has its id {own}; rename it"));
        }
        let all = steps.iter().flat_map(|(id, step)| racer_ids(id, step));
        if all.filter(|other| other == own).count() > 1 {
            return Some(format!("another racer has its id {own}; rename it"));
        }
        let (map, _) = item_of(own)?;
        let is_map = matches!(self.flow.step(map)?.kind, StepKind::Map { .. });
        is_map.then(|| format!("it is an item of map {map}; rename it"))
    }

    /// Every step can run, and what the output reads is sure to have a value
    /// once a run completes.
    fn presence(&mut self) {
        let mut found = Vec::new();
        let presence = Presence::new(self.flow);
        for (id, why) in presence.cannot_run() {
            let why = format!("step {id}: can never run: {why}");
            found.push(Problem::new("never-runs", at_step(id), why));
        }
        let output = self.flow.output.as_ref().filter(|_| found.is_empty());
        for (output, (how, done)) in output.iter().flat_map(|one| {
            presence
                .output_ways()
                .into_iter()
                .map(move |way| (one, way))
        }) {
            let gone = absent(output, &|id| done.contains(id));
            if gone.is_empty() {
                continue;
            }
            let plain = output.required();
            let why = match gone.iter().find(|path| plain.contains(path)) {
                Some(path) => {
                    let step = step_field(path).map(|(id, _)| id);
                    let why = step.and_then(|id| presence.unsure(&id));
                    let why = why.map(|why| format!(" ({why})")).unwrap_or_default();
                    format!(
                        "{path} is not sure to have a value{why}; read it inside firstOf, with what to read instead"
                    )
                }
                None => format!(
                    "firstOf (none of {}) has no value; give it an operand that has one",
                    gone.join(", ")
                ),
            };
            let why = format!("its output: when {how}, {why}");
            found.push(Problem::new("output-absent", "/output", why));
            break;
        }
        self.problems = found;
    }
}
