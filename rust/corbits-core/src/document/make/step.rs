//! The steps, one function for each kind the format has.

use std::fmt;
use std::marker::PhantomData;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::later::{Decides, Later, Looped, Raced, Read, Reads, Seen, StepRef, Unknown};
use super::names::{
    Answering, NamesDirector, NamesFunction, NamesInput, NamesOp, NamesPool, NamesTool,
};
use crate::event::Failure;

/// What a [`map`]'s input is: a list, each item of which is read as an `I`.
#[derive(Debug)]
pub struct ListOf<I>(PhantomData<I>);

/// What each kind of step takes besides its own fields. A test holds it
/// against the format's schema.
pub mod kind {
    macro_rules! kinds {
        ($($name:ident $key:literal),+ $(,)?) => {
            $(#[doc = concat!("A `", $key, "`.")] #[derive(Debug)]
              #[allow(clippy::exhaustive_enums, reason = "there is none")] pub enum $name {})+
            /// A step made of JSON, whose kind is not known here: the loader
            /// says what it takes.
            #[derive(Debug)]
            #[allow(clippy::exhaustive_enums, reason = "there is none")]
            pub enum AnyStep {}
            #[allow(dead_code, reason = "a test reads it")] trait Key { const KEY: &'static str; }
            $(impl Key for $name { const KEY: &'static str = $key; })+
        };
    }
    kinds!(
        ToolStep "tool", RunStep "run", OpStep "call", SendStep "send", ReceiveStep "receive",
        ComputeStep "compute", MapStep "map", LoopStep "loop", WaitStep "wait", RaceStep "race",
    );

    macro_rules! may {
        ($($(#[$attr:meta])* $may:ident $field:literal: $($kind:ident),+;)+) => {
            $(
                $(#[$attr])* pub trait $may {}
                impl $may for AnyStep {}
                $(impl $may for $kind {})+
            )+
            /// Each field that some kinds take, and those kinds.
            #[cfg(test)]
            pub(super) const TAKES: &[(&str, &[&str])] =
                &[$(($field, &[$(<$kind as Key>::KEY),+])),+];
        };
    }
    may! {
        /// A step that is tried again: a tool, a run, an op, a send. Sealed.
        #[diagnostic::on_unimplemented(message = "a `{Self}` takes no `retry`",
            note = "a tool's call, a run, an op and a send do")]
        Retries "retry": ToolStep, RunStep, OpStep, SendStep;
        /// A step that takes a `timeout`: any but a race. Sealed.
        #[diagnostic::on_unimplemented(message = "a `{Self}` takes no `timeout`",
            note = "give the race a racer that is a `wait`, or a racer a `timeout` of its own")]
        Ends "timeoutMs": ToolStep, RunStep, OpStep, SendStep, ReceiveStep, ComputeStep, MapStep, LoopStep, WaitStep;
        /// A step that runs in a pool: a run, a loop. Sealed.
        #[diagnostic::on_unimplemented(message = "a `{Self}` runs in no pool",
            note = "a run and a loop do")]
        Pooled "pool": RunStep, LoopStep;
        /// A step that may be a racer. Sealed.
        #[diagnostic::on_unimplemented(message = "a `{Self}` does not race",
            note = "a racer waits for something outside the run: a tool, a run, a receive, a loop, a wait")]
        Races "race": ToolStep, RunStep, ReceiveStep, LoopStep, WaitStep;
        /// A step that may be a map's. Sealed.
        #[diagnostic::on_unimplemented(message = "a map's step is not a `{Self}`",
            note = "make it a document of its own, and `run` that for each item")]
        Maps "map": ToolStep, RunStep, OpStep, SendStep, ReceiveStep, ComputeStep, LoopStep, WaitStep;
    }

    /// A step has no undo, and this says what it has.
    #[doc(hidden)]
    #[diagnostic::on_unimplemented(
        message = "a step of a document has no `undo`",
        label = "write `.compensate_with(\"id\", |failed| ..)`",
        note = "`compensate` names the step that cleans up when this one fails; `Flow`'s `undo` takes back a step that is done when a later one fails, and the format has no such thing"
    )]
    pub trait Undoes {}
}

/// A step that is in no document yet: what it calls, and all there is to say
/// about it. `O` is what it gives. `I`, what it takes, and `K`, its kind, a
/// program does not say: a function that makes a tool's call answers a
/// `NewStep<Payment>`.
#[must_use = "a step is in the document once `add` is given it"]
pub struct NewStep<O, I = Unknown, K = kind::ToolStep> {
    pub(super) fields: Map<String, Value>,
    pub(super) said: Said,
    pub(super) handler: Option<Box<Handler>>,
    /// What each racer of a race was given.
    racers: Vec<(String, Value)>,
    of: PhantomData<fn(I) -> (O, K)>,
}

/// What is wrong with a step or with the output, and the handles it was made
/// of: each by its field, and forgotten once that is said again.
#[derive(Clone, Debug, Default)]
pub(super) struct Said {
    pub faults: Vec<(String, String)>,
    pub seen: Vec<(String, Seen)>,
}

impl Said {
    fn fault(&mut self, field: &str, why: impl Into<String>) {
        self.faults.push((field.into(), why.into()));
    }

    fn forget(&mut self, field: &str) {
        self.faults.retain(|(of, _)| of != field);
        self.seen.retain(|(of, _)| of != field);
    }

    /// The selector that `field` is now, whose faults and handles are kept
    /// here.
    pub fn take(&mut self, field: &str, read: Read) -> Value {
        self.forget(field);
        let of = |why| (field.to_owned(), why);
        self.faults.extend(read.faults.into_iter().map(of));
        let of = |seen| (field.to_owned(), seen);
        self.seen.extend(read.seen.into_iter().map(of));
        read.selector
    }

    /// `selector`, which `field` is, with its faults and handles.
    fn read(&self, field: &str, selector: Value) -> Read {
        let mut read = Read::new(selector);
        let faults = self.faults.iter().filter(|(of, _)| of == field);
        read.faults = faults.map(|(_, why)| why.clone()).collect();
        let seen = self.seen.iter().filter(|(of, _)| of == field);
        read.seen = seen.map(|(_, seen)| seen.clone()).collect();
        read
    }

    /// Takes over what was said of a step that is held at `at`.
    fn hold(&mut self, at: &str, held: Said) {
        let faults = held.faults.into_iter();
        let faults = faults.map(|(field, why)| (format!("{at}/{field}"), why));
        self.faults.extend(faults);
        let seen = held.seen.into_iter();
        let seen = seen.map(|(field, seen)| (format!("{at}/{field}"), seen));
        self.seen.extend(seen);
    }
}

/// The step a failure goes to, written on the one that fails.
#[derive(Clone)]
pub(super) struct Handler {
    pub id: String,
    /// What stands for the step that fails until it has an id.
    pub failed: String,
    pub step: NewStep<Unknown, Unknown, kind::AnyStep>,
}

impl<O, I, K> Clone for NewStep<O, I, K> {
    fn clone(&self) -> Self {
        Self {
            fields: self.fields.clone(),
            said: self.said.clone(),
            handler: self.handler.clone(),
            racers: self.racers.clone(),
            of: PhantomData,
        }
    }
}

impl<O, I, K> fmt::Debug for NewStep<O, I, K> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "NewStep({})", Value::Object(self.fields.clone()))
    }
}

/// A step that is there, by what `add` gave or by its id as text. Sealed.
#[diagnostic::on_unimplemented(
    message = "`{Self}` names no step",
    note = "give what `add` gave for it, by reference, or its id as text"
)]
pub trait NamesStep {
    #[doc(hidden)]
    fn step(&self) -> (&str, Option<u64>);
}
impl NamesStep for &str {
    fn step(&self) -> (&str, Option<u64>) {
        (self, None)
    }
}
impl NamesStep for String {
    fn step(&self) -> (&str, Option<u64>) {
        (self, None)
    }
}
impl NamesStep for &String {
    fn step(&self) -> (&str, Option<u64>) {
        (self, None)
    }
}
impl<T> NamesStep for StepRef<T> {
    fn step(&self) -> (&str, Option<u64>) {
        (&self.id, self.serial)
    }
}
impl<T> NamesStep for &StepRef<T> {
    fn step(&self) -> (&str, Option<u64>) {
        (&self.id, self.serial)
    }
}

/// A call of a tool by its name alone: `tool("charge")`, or `tool(charge::TOOL)`,
/// which knows its types. [`input`](NewStep::input) gives it its arguments. A
/// call whose arguments are said one by one is `call!(charge { .. })`.
pub fn tool<N: NamesTool>(name: N) -> NewStep<N::Output, N::Input> {
    NewStep::new("tool", name.name().into())
}

/// A call of a module's op, the format's `call`: `call_op(CHARGE)`, or
/// `call_op("payments:charge")`.
pub fn call_op<N: NamesOp>(op: N) -> NewStep<N::Output, N::Input, kind::OpStep> {
    NewStep::new("call", op.name().into())
}

/// A run of a director, an agent, a workflow or a document: by its
/// `DirectorName`, by its ref as text, or by one that is read as the step starts.
pub fn run<D: NamesDirector>(director: D) -> NewStep<D::Output, D::Input, kind::RunStep> {
    NewStep::new("run", Value::Null).reading("run", director.director())
}

/// A pure function of the registry's, by its [`FunctionName`](super::FunctionName)
/// or as text.
pub fn compute<F: NamesFunction>(function: F) -> NewStep<F::Output, F::Input, kind::ComputeStep> {
    NewStep::new("compute", function.name().into())
}

/// A message to an address. [`input`](NewStep::input) is what it says.
pub fn send(to: impl Into<String>) -> NewStep<Unknown, Unknown, kind::SendStep> {
    NewStep::new("send", to.into().into())
}

/// A wait for a module's input. [`accepts`](NewStep::accepts) says which is
/// the one.
pub fn receive<N: NamesInput>(input: N) -> NewStep<N::Output, Unknown, kind::ReceiveStep> {
    NewStep::new("receive", input.name().into())
}

/// Time that passes. It gives what it was given.
pub fn wait(so_long: Duration) -> NewStep<Unknown, Unknown, kind::WaitStep> {
    let mut step = NewStep::new("wait", Value::Null);
    let time = step.millis("wait", so_long);
    step.with("wait", json!({ "forMs": time }))
}

/// Waits until a time, in ISO 8601: `wait_until(&order.due_at)`.
pub fn wait_until(time: impl Reads<String>) -> NewStep<Unknown, Unknown, kind::WaitStep> {
    let mut time = time.given();
    time.selector = json!({ "until": time.selector });
    NewStep::new("wait", Value::Null).reading("wait", time)
}

/// This step for each item of a list, which [`input`](NewStep::input) gives.
pub fn map<O, I, K: kind::Maps>(
    step: NewStep<O, I, K>,
) -> NewStep<Vec<O>, ListOf<I>, kind::MapStep> {
    let mut map = NewStep::new("map", Value::Null);
    let step = map.held("map", step);
    map.with("map", step)
}

/// Runs of a director one after another, for as long as the function `again`
/// says so and `most` times at most: the format's `loop`, its `while` and its
/// `maxIterations`.
pub fn loop_while<D: NamesDirector>(
    director: D,
    again: impl Answering<bool>,
    most: u32,
) -> NewStep<Looped<D::Output>, D::Input, kind::LoopStep> {
    let step = NewStep::new("loop", Value::Null).reading("loop", director.director());
    step.with("while", again.name()).with("maxIterations", most)
}

/// Several steps at once, of which the first to settle wins:
/// `race().racer("manager", ask).racer("nobody", wait(DAY))`. A time limit on
/// a person's answer is this.
pub fn race() -> NewStep<Raced, Unknown, kind::RaceStep> {
    NewStep::new("race", json!({}))
}

/// The last whole number before which a double holds every one.
const MOST: u64 = 1 << 53;

impl<O, I, K> NewStep<O, I, K> {
    pub(super) fn new(kind: &str, calls: Value) -> Self {
        Self::of_fields(Map::from_iter([(kind.to_owned(), calls)]))
    }

    pub(super) fn of_fields(fields: Map<String, Value>) -> Self {
        Self {
            fields,
            said: Said::default(),
            handler: None,
            racers: Vec::new(),
            of: PhantomData,
        }
    }

    /// The same step, said to be of other types.
    pub(super) fn retyped<P, J, L>(self) -> NewStep<P, J, L> {
        NewStep {
            fields: self.fields,
            said: self.said,
            handler: self.handler,
            racers: self.racers,
            of: PhantomData,
        }
    }

    fn with(mut self, field: &str, value: impl Into<Value>) -> Self {
        self.fields.insert(field.into(), value.into());
        self
    }

    fn reading(mut self, field: &str, read: Read) -> Self {
        let selector = self.said.take(field, read);
        self.with(field, selector)
    }

    fn naming(&mut self, field: &str, step: &impl NamesStep) -> String {
        let (id, serial) = step.step();
        let (step, gives) = (id.to_owned(), None);
        self.said.seen.extend(serial.map(|serial| {
            let seen = Seen {
                step: step.clone(),
                serial,
                gives,
            };
            (field.to_owned(), seen)
        }));
        step
    }

    /// The fields of a step held in this one, whose faults are now its own.
    fn held<P, J, L>(&mut self, at: &str, step: NewStep<P, J, L>) -> Map<String, Value> {
        self.said.hold(at, step.said);
        step.fields
    }

    /// Milliseconds as the loader is told them: one that is not whole it
    /// refuses itself.
    fn millis(&mut self, field: &str, time: Duration) -> Value {
        self.said.forget(field);
        let whole = time.as_millis();
        if whole > u128::from(MOST) {
            let why =
                format!("{time:?} is past 2^53 milliseconds, where a document's numbers round");
            self.said.fault(field, why);
            return MOST.into();
        }
        match u64::try_from(whole) {
            Ok(whole) if time.subsec_nanos().is_multiple_of(1_000_000) => whole.into(),
            _ => json!(time.as_secs_f64() * 1000.0),
        }
    }

    /// What it is given: `&order.id`, a value known now, `later!(Drafts { style,
    /// facts })`. Left out, it is what the run is given for a step after no
    /// other, and what the one step before it gave for a step after one.
    pub fn input(self, input: impl Reads<I>) -> Self {
        self.reading("input", input.given())
    }

    /// Comes after this step too, though it reads nothing of it; said again,
    /// after both. What a step reads it comes after unsaid.
    pub fn after(mut self, step: impl NamesStep) -> Self {
        let id = self.naming("after", &step);
        let after = self.fields.entry("after").or_insert_with(|| json!([]));
        if let Some(after) = after.as_array_mut() {
            after.push(id.into());
        }
        self
    }

    /// Runs only when this is true; said again, when both are. When it is
    /// not, the step is skipped, and with it each that reads what it gives
    /// without [`or`](Later::or).
    pub fn when(self, condition: impl Decides) -> Self {
        self.only_when(vec![condition.given()])
    }

    /// Every one of these, and what it has already.
    pub(super) fn only_when(self, conditions: Vec<Read>) -> Self {
        let mut all = conditions;
        if let Some(own) = self.fields.get("when") {
            all.insert(0, self.said.read("when", own.clone()));
        }
        if all.is_empty() {
            return self;
        }
        self.reading("when", Read::all(all))
    }

    /// Tries it so often at most, the first try among them, and waits
    /// `backoff` before the second, then twice as long before each.
    pub fn retry(mut self, attempts: u32, backoff: Duration) -> Self
    where
        K: kind::Retries,
    {
        let backoff = self.millis("retry", backoff);
        self.with(
            "retry",
            json!({ "attempts": attempts, "backoffMs": backoff }),
        )
    }

    /// How long one attempt may take. It then fails with `timeout`.
    pub fn timeout(mut self, wait: Duration) -> Self
    where
        K: kind::Ends,
    {
        let wait = self.millis("timeoutMs", wait);
        self.with("timeoutMs", wait)
    }

    /// The step that cleans up once this one failed for good, and the run
    /// then fails as this did. It is not the `undo` of a [`Flow`](crate::Flow),
    /// which takes back what is *done* when a later step fails.
    pub fn compensate(self, step: impl NamesStep) -> Self {
        self.routed("compensate", &step)
    }

    /// [`compensate`](Self::compensate) with the step itself, which is added
    /// with this one, under this id. It is told why this one failed:
    ///
    /// ```text
    /// .compensate_with("release", |failed| call!(release { shelf, why: failed.message }))
    /// ```
    pub fn compensate_with<P, J, L>(
        self,
        id: impl Into<String>,
        step: impl FnOnce(Later<Failure>) -> NewStep<P, J, L>,
    ) -> Self {
        self.handled("compensate", id.into(), step)
    }

    /// The step that stands in once this one failed for good, and the run
    /// goes on.
    pub fn on_failure(self, step: impl NamesStep) -> Self {
        self.routed("onFailure", &step)
    }

    /// [`on_failure`](Self::on_failure) with the step itself, which is added
    /// with this one, under this id, and told why this one failed. What
    /// either gave is `paid.or(doc.step::<Payment>("by-invoice"))`.
    pub fn on_failure_with<P, J, L>(
        self,
        id: impl Into<String>,
        step: impl FnOnce(Later<Failure>) -> NewStep<P, J, L>,
    ) -> Self {
        self.handled("onFailure", id.into(), step)
    }

    fn routed(mut self, field: &str, step: &impl NamesStep) -> Self {
        self.handler = None;
        self.said.forget(field);
        let id = self.naming(field, step);
        self.with(field, id)
    }

    fn handled<P, J, L>(
        self,
        field: &str,
        id: String,
        step: impl FnOnce(Later<Failure>) -> NewStep<P, J, L>,
    ) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        // No id has such a character, so nothing an author says is this.
        let failed = format!("steps.\u{0}{}.", NEXT.fetch_add(1, Ordering::Relaxed));
        let step = step(Later::made(Read::path(format!("{failed}error")))).retyped();
        let mut this = self.routed(field, &id);
        this.handler = Some(Box::new(Handler { id, failed, step }));
        this
    }

    /// The pool it runs in: a name, or one that is read as it starts,
    /// `order.region.among(["eu", "us"])`.
    pub fn pool(self, pool: impl NamesPool) -> Self
    where
        K: kind::Pooled,
    {
        let (read, names) = pool.pool();
        let mut this = self.reading("pool", read);
        this.fields.shift_remove("pools");
        match names {
            Some(names) => this.with("pools", names),
            None => this,
        }
    }

    /// How long it may wait for an executor of its pool, before it fails, as
    /// `schedule-to-start-exceeded`. A run that ends of it has the code
    /// `invalid-commands`, for that one is a node's alone to give: read the
    /// child's error in [`RunState::children`](crate::RunState::children).
    pub fn schedule_to_start(mut self, wait: Duration) -> Self
    where
        K: kind::Pooled,
    {
        let wait = self.millis("scheduleToStartMs", wait);
        self.with("scheduleToStartMs", wait)
    }

    #[doc(hidden)]
    pub fn undo<U>(self, _: U) -> Self
    where
        Self: kind::Undoes,
    {
        self
    }
}

impl NewStep<Unknown, Unknown, kind::AnyStep> {
    /// A step as JSON, as an editor or a model sends it: `{ "tool": "charge" }`.
    pub fn from_json(step: Value) -> Self {
        match step {
            Value::Object(fields) => Self::of_fields(fields),
            other => {
                let mut step = Self::of_fields(Map::new());
                step.said
                    .fault("", format!("a step is an object, got {other}"));
                step
            }
        }
    }
}

impl<O, I> NewStep<O, I, kind::SendStep> {
    /// The message's subject.
    pub fn subject(self, subject: impl Into<String>) -> Self {
        self.with("subject", subject.into())
    }
}

impl<O, I> NewStep<O, I, kind::ReceiveStep> {
    /// The function that says whether an input is the one waited for: the
    /// format's `where`, a word Rust keeps.
    pub fn accepts(self, function: impl Answering<bool>) -> Self {
        self.with("where", function.name())
    }
}

impl<O, I> NewStep<O, I, kind::LoopStep> {
    /// The function that makes the next run's input. Left out, it is what the
    /// last one gave.
    pub fn carry(self, function: impl Answering<I>) -> Self {
        self.with("carry", function.name())
    }
}

impl<O, I> NewStep<Vec<O>, ListOf<I>, kind::MapStep> {
    /// The most at once.
    pub fn concurrency(self, most: u32) -> Self {
        self.with("concurrency", most)
    }

    /// How many may fail, each of which gives `null` in the list.
    pub fn tolerate(self, failures: u32) -> NewStep<Vec<Option<O>>, ListOf<I>, kind::MapStep> {
        self.with("tolerate", failures).retyped()
    }
}

impl NewStep<Raced, Unknown, kind::RaceStep> {
    /// Adds a racer. All racers read one input, the race's: that of a
    /// `call!(..)` here is made the race's.
    pub fn racer<O, I, K: kind::Races>(
        mut self,
        name: impl Into<String>,
        step: NewStep<O, I, K>,
    ) -> Self {
        let name = name.into();
        let mut fields = self.held(&format!("race/{name}"), step);
        let input = fields.shift_remove("input");
        self.racers
            .extend(input.map(|input| (format!("racer {name}"), input)));
        if let Some(racers) = self.fields.get_mut("race").and_then(Value::as_object_mut) {
            if racers.contains_key(&name) {
                self.said
                    .fault("race", format!("two racers are named {name}"));
            } else {
                racers.insert(name, Value::Object(fields));
            }
        }
        self
    }
}

impl<O, I, K> NewStep<O, I, K> {
    /// The race's input is where the format has what its racers read, so
    /// there it is put.
    pub(super) fn settle_race(&mut self) {
        let mut given = std::mem::take(&mut self.racers);
        if given.is_empty() {
            return;
        }
        let own = self.fields.get("input").cloned();
        given.extend(own.map(|input| ("the race".to_owned(), input)));
        let (first, input) = given.remove(0);
        if let Some((other, _)) = given.iter().find(|(_, other)| *other != input) {
            let why = format!("{first} and {other} are given different things, and all racers read one input, the race's: give each what any needs, or run them as steps of their own");
            self.said.fault("race", why);
        }
        self.fields.insert("input".into(), input);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::kind::TAKES;
    use corbits_core_document::WorkflowDocument;

    /// The compiler's table and the format's schema say the same.
    #[test]
    fn each_kind_takes_what_the_schema_says() {
        let schema = WorkflowDocument::schema();
        let of = |list: &str, field: &str| -> Vec<String> {
            let each = schema["$defs"][list]["oneOf"].as_array().unwrap().iter();
            let has = each.filter(|one| one["properties"].get(field).is_some());
            let mut kinds: Vec<String> = has
                .map(|one| one["required"][0].as_str().unwrap().to_owned())
                .collect();
            kinds.sort();
            kinds
        };
        for (field, kinds) in TAKES {
            let mut kinds: Vec<String> = kinds.iter().map(ToString::to_string).collect();
            kinds.sort();
            let said = match *field {
                "map" => every(&schema["$defs"]["item"]),
                "race" => every(&schema["$defs"]["racer"]),
                field => of("step", field),
            };
            assert_eq!(kinds, said, "{field}");
        }
    }

    fn every(list: &Value) -> Vec<String> {
        let each = list["oneOf"].as_array().unwrap().iter();
        let mut kinds: Vec<String> = each
            .map(|one| one["required"][0].as_str().unwrap().to_owned())
            .collect();
        kinds.sort();
        kinds
    }
}
