//! The document that is being made.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

use corbits_core_document::engine::hint;
use corbits_core_document::{InvalidDocument, Problem, WorkflowDocument};
use serde_json::{json, Map, Value};

use super::later::{Decides, Given, Later, Read, Seen, StepRef, Unknown};
use super::step::kind::AnyStep;
use super::step::{Handler, NamesStep, NewStep};

/// Makes a [`WorkflowDocument`], or changes one: steps are added one by one,
/// and each gives what stands for it.
///
/// ```
/// use corbits_core::document::{call, DocumentBuilder, Later};
/// use corbits_core::{tool, Shaped};
/// # use serde::{Deserialize, Serialize};
///
/// #[derive(Serialize, Deserialize, Shaped)]
/// struct Order { id: String, cents: u32 }
///
/// /// Charges the card.
/// #[tool]
/// fn charge(order: String, cents: u32) -> String { format!("R-{order}-{cents}") }
/// /// Sends a mail.
/// #[tool]
/// fn mail(text: String) -> String { text }
///
/// let mut doc = DocumentBuilder::new("order");
/// let order: Later<Order> = doc.input();
/// let receipt = doc.add("charge", call!(charge { order: order.id, cents: order.cents }));
/// doc.add("mail", call!(mail { text: receipt }));
/// doc.output(&receipt);
/// let document = doc.build()?;
/// # assert_eq!(document.as_json()["steps"]["mail"]["input"]["object"]["text"]["from"], "steps.charge.output");
/// # Ok::<(), corbits_core::document::InvalidDocument>(())
/// ```
///
/// **What comes after what.** A step begins as soon as all that it reads is
/// there, so two that read nothing of each other run at once, in whatever
/// order they are written. `.after(&step)` has one wait for another.
///
/// Nothing it is told fails before [`build`](Self::build), which tells every
/// mistake at its step and place, in the words a document that is read is
/// refused with.
#[derive(Clone, Debug)]
pub struct DocumentBuilder {
    written: Map<String, Value>,
    steps: Map<String, Value>,
    /// The number and the type each step here was last added with.
    added: HashMap<String, (u64, &'static str)>,
    /// Every number this builder gave out.
    numbers: HashSet<u64>,
    /// The handles each step was made of; the output's are under none.
    seen: HashMap<Option<String>, Vec<(String, Seen)>>,
    /// What is wrong with each step and with the output, and in which field:
    /// forgotten once that is said again.
    faults: HashMap<Option<String>, Vec<(String, String)>>,
    whens: Vec<Read>,
    problems: Vec<Problem>,
}

/// To change a document that was loaded.
impl From<&WorkflowDocument> for DocumentBuilder {
    fn from(document: &WorkflowDocument) -> Self {
        let written = document.as_json().as_object().cloned().unwrap_or_default();
        let steps = written.get("steps").and_then(Value::as_object).cloned();
        Self::of(written, steps.unwrap_or_default())
    }
}

impl DocumentBuilder {
    /// A document of this id, the ref its runs are started of, with no steps
    /// yet.
    pub fn new(id: impl Into<String>) -> Self {
        let id = Value::from(id.into());
        let written = [("id".to_owned(), id), ("steps".to_owned(), json!({}))];
        Self::of(Map::from_iter(written), Map::new())
    }

    fn of(written: Map<String, Value>, steps: Map<String, Value>) -> Self {
        Self {
            written,
            steps,
            added: HashMap::new(),
            numbers: HashSet::new(),
            seen: HashMap::new(),
            faults: HashMap::new(),
            whens: Vec::new(),
            problems: Vec::new(),
        }
    }

    /// Gives the document another id.
    pub fn id(&mut self, id: impl Into<String>) {
        self.written.insert("id".into(), id.into().into());
    }

    /// The tools its steps may call. Unsaid, they may call any.
    pub fn tools<N: Into<String>>(&mut self, names: impl IntoIterator<Item = N>) {
        let names: Vec<String> = names.into_iter().map(Into::into).collect();
        self.written.insert("tools".into(), json!(names));
    }

    /// What a run is started with: `let order: Later<Order> = doc.input();`.
    #[allow(clippy::unused_self, reason = "it is this document's")]
    pub fn input<T>(&self) -> Later<T> {
        Later::made(Read::path("input"))
    }

    /// Adds a step under this id, and gives what stands for it: hand that to
    /// the steps that read what this one gives, or a field of it.
    pub fn add<O, I, K>(&mut self, id: impl Into<String>, step: NewStep<O, I, K>) -> StepRef<O> {
        let id = id.into();
        if self.steps.contains_key(&id) {
            let why =
                format!("step {id}: is there already; give this one another id, or say `replace`");
            self.problems.push(Problem::new("id", at_step(&id), why));
            return StepRef::new(&id, None);
        }
        self.put(&id, step)
    }

    /// Puts a step where the one of this id is. What reads it reads this one;
    /// where this gives another type, hand on the `StepRef` this gives.
    pub fn replace<O, I, K>(&mut self, id: impl NamesStep, step: NewStep<O, I, K>) -> StepRef<O> {
        let (id, _) = id.step();
        if !self.steps.contains_key(id) {
            self.unknown("replace", id);
        }
        self.put(id, step)
    }

    /// Changes the step of this id: `doc.change("charge", |step| step.retry(5,
    /// MINUTE))`. All that is not said again stays.
    pub fn change<O, I, K>(
        &mut self,
        id: impl NamesStep,
        change: impl FnOnce(NewStep<Unknown, Unknown, AnyStep>) -> NewStep<O, I, K>,
    ) {
        let (id, _) = id.step();
        let Some(mut step) = self.copy(id) else {
            return self.unknown("change", id);
        };
        step.seen = self.seen.get(&Some(id.into())).cloned().unwrap_or_default();
        let had = self.added.get(id).copied();
        self.put(id, change(step));
        match had {
            Some(had) => self.added.insert(id.into(), had),
            None => self.added.remove(id),
        };
    }

    /// A copy of the step of this id, to add under another or elsewhere.
    pub fn copy(&self, id: impl NamesStep) -> Option<NewStep<Unknown, Unknown, AnyStep>> {
        let (id, _) = id.step();
        let mut step = NewStep::from_json(self.steps.get(id)?.clone());
        // What was wrong with it is no better in a copy.
        let faults = self.faults.get(&Some(id.to_owned()));
        step.faults = faults.cloned().unwrap_or_default();
        Some(step)
    }

    /// Takes a step out. `build` tells of whatever still names it.
    pub fn remove(&mut self, id: impl NamesStep) {
        let (id, _) = id.step();
        if self.steps.shift_remove(id).is_none() {
            return self.unknown("remove", id);
        }
        self.added.remove(id);
        let id = Some(id.to_owned());
        self.seen.remove(&id);
        self.faults.remove(&id);
    }

    /// The step of this id, which was loaded or is named before it is added,
    /// as one that gives a `T`, on your word: `let shipped: StepRef<String> =
    /// doc.step("ship");`.
    #[allow(clippy::unused_self, reason = "it is this document's")]
    pub fn step<T>(&self, id: impl Into<String>) -> StepRef<T> {
        StepRef::new(&id.into(), None)
    }

    /// Every step that `steps` adds runs only when `condition` is true. What
    /// they give has a value then alone, so it is read by [`or`](Later::or):
    ///
    /// ```text
    /// let laptop = doc.when(&hire.remote, |doc| doc.add("laptop", ..));
    /// let desk = doc.when(hire.remote.not(), |doc| doc.add("desk", ..));
    /// let kit = laptop.or(&desk).or("none");
    /// ```
    ///
    /// `steps` runs once, now, whatever the run will find: it is a `Fn`, so
    /// that it cannot set a variable outside it. It hands out what it returns.
    pub fn when<T>(&mut self, condition: impl Decides, steps: impl Fn(&mut Self) -> T) -> T {
        self.whens.push(condition.given());
        let made = steps(self);
        self.whens.pop();
        made
    }

    /// What a run completes with: `&receipt`, `later!(Done { receipt })`.
    /// Unsaid, it is what every step gave, by the steps' ids.
    pub fn output(&mut self, output: impl Given) {
        let read = output.given();
        let faults = read.faults.into_iter();
        let faults = faults.map(|why| (String::new(), why)).collect();
        self.faults.insert(None, faults);
        let seen = read.seen.into_iter();
        let seen = seen.map(|seen| (String::new(), seen)).collect();
        self.seen.insert(None, seen);
        self.written.insert("output".into(), read.selector);
    }

    /// The document, checked as one that is read is.
    ///
    /// # Errors
    ///
    /// When it is no workflow, with every problem of the first kind met.
    pub fn build(mut self) -> Result<WorkflowDocument, InvalidDocument> {
        self.look_through();
        let Self {
            mut written,
            steps,
            problems,
            ..
        } = self;
        if !problems.is_empty() {
            let id = written.get("id").and_then(Value::as_str);
            return Err(InvalidDocument::new(id, problems));
        }
        written.insert("steps".into(), Value::Object(steps));
        WorkflowDocument::from_json(Value::Object(written)).map_err(said_here)
    }

    fn put<O, I, K>(&mut self, id: &str, step: NewStep<O, I, K>) -> StepRef<O> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let serial = NEXT.fetch_add(1, Ordering::Relaxed);
        self.numbers.insert(serial);
        self.added
            .insert(id.into(), (serial, std::any::type_name::<O>()));
        self.write(id, step.only_when(self.whens.clone()));
        StepRef::new(id, Some(serial))
    }

    fn write<O, I, K>(&mut self, id: &str, mut step: NewStep<O, I, K>) {
        step.settle_race();
        self.faults.insert(Some(id.into()), step.faults);
        self.seen.insert(Some(id.into()), step.seen);
        self.steps.insert(id.into(), Value::Object(step.fields));
        if let Some(handler) = step.handler {
            let Handler {
                id: other,
                failed,
                step,
            } = *handler;
            let step = of_failed(step, &failed, &format!("steps.{id}."));
            // It runs for the failure alone, whatever the step's `when`.
            let whens = std::mem::take(&mut self.whens);
            self.add(other, step);
            self.whens = whens;
        }
    }

    fn unknown(&mut self, what: &str, id: &str) {
        let hint = hint(id, self.steps.keys().map(String::as_str));
        let why = format!("{what} names {id}, which is not a step{hint}");
        self.problems.push(Problem::new("names", at_step(id), why));
    }

    /// What is wrong with each step and then with the output, each handle
    /// that was read among it: whether it is of a step that is here and gives
    /// what it gave then.
    fn look_through(&mut self) {
        let mut found = Vec::new();
        for reader in self.steps.keys().map(|id| Some(id.clone())).chain([None]) {
            let (of, place) = match &reader {
                Some(id) => (format!("step {id}"), at_step(id)),
                None => ("its output".into(), "/output".into()),
            };
            let mut tell = |code, field: &str, why: &str| {
                let slash = if field.is_empty() { "" } else { "/" };
                let at = format!("{place}{slash}{field}");
                found.push(Problem::new(code, at, format!("{of}: {why}")));
            };
            for (field, why) in self.faults.get(&reader).into_iter().flatten() {
                tell("field", field, why);
            }
            for (field, seen) in self.seen.get(&reader).into_iter().flatten() {
                if let Some((code, why)) = self.wrong(seen) {
                    tell(code, field, &why);
                }
            }
            let written = match &reader {
                Some(id) => self.steps.get(id),
                None => self.written.get("output"),
            };
            if written.is_some_and(|it| it.to_string().contains("\"steps.\\u0000")) {
                tell("path", "", "reads why another step failed, which only the step written in its `compensate_with` or `on_failure_with` is told; elsewhere it is `.error()` of what `add` gave");
            }
        }
        self.problems.extend(found);
    }

    fn wrong(&self, seen: &Seen) -> Option<(&'static str, String)> {
        let Seen {
            step,
            serial,
            gives,
        } = seen;
        if !self.numbers.contains(serial) {
            return Some(("names", format!("{step} is a step of another DocumentBuilder; the one of this id here is `doc.step(\"{step}\")`")));
        }
        // One that was taken out the loader tells of.
        let (now, gives_now) = self.added.get(step)?;
        let gives = gives.as_ref().filter(|_| now != serial)?;
        let unknown = std::any::type_name::<Unknown>();
        if gives == gives_now || [*gives, *gives_now].contains(&unknown) {
            return None;
        }
        let (had, has) = (short(gives), short(gives_now));
        Some(("field", format!("reads what {step} gave before it was replaced, a {had}, and it gives a {has} now; read what `replace` gave")))
    }
}

/// Where a step is, as a JSON Pointer.
fn at_step(id: &str) -> String {
    format!("/steps/{}", id.replace('~', "~0").replace('/', "~1"))
}

/// Every path to the step that failed, as one to `id`.
fn of_failed<O, I, K>(mut step: NewStep<O, I, K>, failed: &str, id: &str) -> NewStep<O, I, K> {
    fn walk(value: &mut Value, failed: &str, id: &str) {
        match value {
            Value::Object(held) => {
                if let Some(Value::String(path)) = held.get_mut("from") {
                    if let Some(rest) = path.strip_prefix(failed) {
                        *path = format!("{id}{rest}");
                    }
                }
                held.values_mut().for_each(|one| walk(one, failed, id));
            }
            Value::Array(each) => each.iter_mut().for_each(|one| walk(one, failed, id)),
            _ => {}
        }
    }
    step.fields
        .values_mut()
        .for_each(|field| walk(field, failed, id));
    if let Some(handler) = &mut step.handler {
        handler.step = of_failed(handler.step.clone(), failed, id);
    }
    step
}

/// What the loader says in the words of the format, and what a caller of this
/// builder writes for it, by the code of the problem.
const SAID_HERE: [(&str, &str, &str); 5] = [
    (
        "output-absent",
        "read it inside firstOf, with what to read instead",
        "read it by `.or(..)`, ending in a value known now (`firstOf` in JSON)",
    ),
    (
        "output-absent",
        ", firstOf (none of ",
        ", its `.or(..)` (none of ",
    ),
    (
        "output-absent",
        "; give it an operand that has one",
        "; end it in a value known now",
    ),
    (
        "never-runs",
        "read steps that exclude each other through firstOf",
        "read steps that exclude each other by `.or(..)` (`firstOf` in JSON)",
    ),
    (
        "error-read",
        ", which has neither onFailure nor compensate;",
        ", which has neither `.on_failure(..)` nor `.compensate(..)`;",
    ),
];

/// The loader's words, with this builder's for what it offers. The words are
/// looked for from the end and each holds a space, which no step's id does, so
/// what a person called a step is left as it is.
fn said_here(refused: InvalidDocument) -> InvalidDocument {
    refused.reworded(|problem| {
        let mut message = problem.message.clone();
        for (code, there, here) in SAID_HERE {
            if code != problem.code {
                continue;
            }
            if let Some((before, after)) = message.rsplit_once(there) {
                message = format!("{before}{here}{after}");
            }
        }
        message
    })
}

/// `a::Paid<b::C>` as `Paid<C>`.
fn short(name: &str) -> String {
    let mut said = String::new();
    let mut last = String::new();
    let mut rest = name.chars().peekable();
    while let Some(c) = rest.next() {
        if c == ':' && rest.peek() == Some(&':') {
            rest.next();
            last.clear();
        } else if c.is_alphanumeric() || c == '_' {
            last.push(c);
        } else {
            said.push_str(&std::mem::take(&mut last));
            said.push(c);
        }
    }
    said + &last
}
