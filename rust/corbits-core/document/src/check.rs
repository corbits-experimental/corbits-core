//! What a document is refused for beyond its form: every rule of the stored
//! format's that needs no more than the document.

use crate::flow::{item_of, racer_ids, Flow};
use crate::order::{order, ById};
use crate::presence::{absent, Presence};
use crate::problem::{hint, part, Problem};
use crate::selector::{split_path, step_field, Segment, Selector};
use crate::step::{inner_at, Address, Placement, Step, StepKind};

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

/// Asks one kind of question of a whole flow after another: a later one is
/// asked only of a flow the earlier found nothing wrong with.
pub(crate) fn check(flow: &mut Flow) -> Vec<Problem> {
    let rounds: [fn(&mut Flow) -> Vec<Problem>; 5] = [names, order_steps, inputs, fields, presence];
    for round in rounds {
        let problems = round(flow);
        if !problems.is_empty() {
            return problems;
        }
    }
    Vec::new()
}

/// Every name a step or a path says is a step's.
fn names(flow: &mut Flow) -> Vec<Problem> {
    let mut checker = Checker::new(flow);
    if let Some(why) = name_problem(&flow.id) {
        checker.no("id", "/id", format!("its id {why}"));
    }
    if flow.steps.is_empty() {
        checker.no("not-a-workflow", "/steps", "has no steps");
    }
    for (id, step) in &flow.steps {
        let (of, at) = (format!("step {id}"), at_step(id));
        if !is_id(id) {
            let why = format!("{of}: its id is not a protocol id: {AN_ID}");
            checker.no("id", &at, why);
        }
        if step.on_failure.is_some() && step.compensate.is_some() {
            let why = format!("{of}: takes onFailure or compensate, not both: with onFailure the named step stands in and the run goes on; with compensate it runs and the run still fails");
            checker.no("handlers", format!("{at}/compensate"), why);
        }
        checker.others(id, &at, step);
        for (at, selector) in step.selectors_at(&at) {
            checker.paths(Some(id), &of, &at, selector);
        }
    }
    if let Some(output) = &flow.output {
        checker.paths(None, "its output", "/output", output);
    }
    checker.problems
}

/// Puts each step after what it reads, and finds no step waiting on itself.
fn order_steps(flow: &mut Flow) -> Vec<Problem> {
    let ids: Vec<String> = flow.ids().into_iter().map(ToOwned::to_owned).collect();
    for (_, step) in &mut flow.steps {
        let named = [std::mem::take(&mut step.after), step.reads()].concat();
        let after = ids.iter().filter(|id| named.contains(id));
        step.after = after.cloned().collect();
    }
    let Err(cycle) = order(flow, &ById::new(flow)) else {
        return Vec::new();
    };
    let why = format!("steps {} wait on each other in a cycle", cycle.join(" -> "));
    vec![Problem::new("cycle", at_step(cycle[0]), why)]
}

/// A step after no other reads the run's input, a step after one reads that
/// step's output, and any other says what it reads.
fn inputs(flow: &mut Flow) -> Vec<Problem> {
    let mut problems = Vec::new();
    for (id, step) in &mut flow.steps {
        if step.input.is_some()
            || matches!(step.kind, StepKind::Send { .. } | StepKind::Receive { .. })
        {
            continue;
        }
        let path = match &step.after[..] {
            [] => "input".to_owned(),
            [one] => format!("steps.{one}.output"),
            more => {
                let after = more.join(", ");
                let why = format!("step {id}: comes after {after} and has no input; give it an input saying what it reads");
                problems.push(Problem::new("input", at_step(id), why));
                continue;
            }
        };
        step.input = Some(Selector::From(path));
    }
    problems
}

/// What each kind of step says of itself, and what is read that no run has.
fn fields(flow: &mut Flow) -> Vec<Problem> {
    let mut checker = Checker::new(flow);
    for (id, step) in &flow.steps {
        let (of, at) = (format!("step {id}"), at_step(id));
        for (at, selector) in step.selectors_at(&at) {
            checker.errors(&of, &at, selector);
            checker.winners(&of, &at, selector);
        }
        checker.calls(&of, &at, step);
        checker.map(id, &at, step);
        checker.race(id, &at, step);
    }
    if let Some(output) = &flow.output {
        checker.winners("its output", "/output", output);
    }
    checker.problems
}

/// Every step can run, and what the output reads is sure to have a value once
/// a run completes.
fn presence(flow: &mut Flow) -> Vec<Problem> {
    let presence = Presence::new(flow);
    let never = |(id, why)| {
        let why = format!("step {id}: can never run: {why}");
        Problem::new("never-runs", at_step(id), why)
    };
    let mut problems: Vec<Problem> = presence.cannot_run().into_iter().map(never).collect();
    if let (Some(output), true) = (&flow.output, problems.is_empty()) {
        problems.extend(output_absent(output, &presence));
    }
    problems
}

/// The first way for a run to complete that leaves the output without a value.
fn output_absent(output: &Selector, presence: &Presence<'_>) -> Option<Problem> {
    let ways = presence.output_ways().into_iter();
    let (how, gone) = ways
        .map(|(how, done)| (how, absent(output, &|id| done.contains(id))))
        .find(|(_, gone)| !gone.is_empty())?;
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
    Some(Problem::new("output-absent", "/output", why))
}

/// What a round finds wrong with a flow it only reads.
struct Checker<'a> {
    flow: &'a Flow,
    problems: Vec<Problem>,
}

impl<'a> Checker<'a> {
    fn new(flow: &'a Flow) -> Self {
        let problems = Vec::new();
        Self { flow, problems }
    }

    fn no(&mut self, code: &'static str, at: impl Into<String>, why: impl Into<String>) {
        self.problems.push(Problem::new(code, at, why));
    }

    fn ids(&self) -> impl Iterator<Item = &'a str> {
        self.flow.steps.iter().map(|(id, _)| id.as_str())
    }

    /// The steps that one comes after or routes to are others there are.
    fn others(&mut self, id: &str, at: &str, step: &Step) {
        let after = step.after.iter().enumerate();
        let after = after.map(|(n, dep)| ("after", format!("{at}/after/{n}"), dep));
        let routes = [
            ("onFailure", &step.on_failure),
            ("compensate", &step.compensate),
        ];
        let routes = routes
            .into_iter()
            .filter_map(|(field, to)| Some((field, format!("{at}/{field}"), to.as_ref()?)));
        for (field, at, other) in after.chain(routes) {
            if other == id {
                let why = format!("step {id}: {field} names the step itself");
                self.no("names", at, why);
            } else if self.flow.step(other).is_none() {
                let hint = hint(other, self.ids());
                let why = format!("step {id}: {field} names {other}, which is not a step{hint}");
                self.no("names", at, why);
            }
        }
    }

    fn paths(&mut self, own: Option<&str>, of: &str, at: &str, selector: &Selector) {
        for read in selector.paths_at(at) {
            if let Some(why) = self.misread(own, read.path) {
                self.no("path", read.at, format!("{of}: path {} {why}", read.path));
            }
        }
    }

    /// Why a path reads neither the run's input nor another step's input,
    /// output or error.
    fn misread(&self, own: Option<&str>, path: &str) -> Option<String> {
        let segments = split_path(path).unwrap_or_default();
        let key = |at: usize| match segments.get(at) {
            Some(Segment::Key(key)) => key.as_str(),
            _ => "",
        };
        let (from, step, field) = (key(0), key(1), key(2));
        if from == "input" {
            return None;
        }
        if from != "steps" || step.is_empty() || !["input", "output", "error"].contains(&field) {
            let meant = if self.flow.step(from).is_some() {
                format!("; did you mean steps.{from}.output?")
            } else {
                String::new()
            };
            return Some(format!("reads nothing; a path is input or steps.<id>.input, .output or .error, then keys with dots and indices as [0]{meant}"));
        }
        if self.flow.step(step).is_none() {
            let hint = hint(step, self.ids());
            return Some(format!("names {step}, which is not a step{hint}"));
        }
        (own == Some(step)).then(|| "reads the step itself".into())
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
        let taken = |other: &&str| item_of(other).is_some_and(|(map, _)| map == id);
        if let Some(taken) = self.ids().find(taken) {
            let why = format!("{of}: step {taken} has the id of one of its items; rename it");
            self.no("id", at_step(taken), why);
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
}
