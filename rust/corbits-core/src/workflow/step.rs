//! One thing a workflow waits for, and all there is to say about it before it
//! is awaited.

use std::fmt;
use std::future::Future;
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::Value;

use super::book::{millis, Gave};
use super::host::Host;
use super::record::{check_asked, check_undo, Record, Retry, UndoOf, What};
use super::refused::{not_whole, refused};
use super::spot::locked;
use super::undo::{written, Given, Undoing};
use super::Flow;
use crate::event::shapes::{GateAnswer, InferenceSourceRef};
use crate::event::{Failure, Id};
use crate::names::{json_in, read, UNEXPECTED};
use crate::shaped::Shaped;

/// Marks a [`Step`] that does something: a call, an op or a child. It alone
/// can be the [undo](Step::undo) of another.
#[derive(Debug)]
pub enum Acts {}

/// Marks a [`Step`] that waits for something, so there is nothing it could
/// take back.
#[derive(Debug)]
pub enum Waits {}

/// All there is to a step before it begins.
struct Plan {
    name: String,
    asked: Result<Record, Failure>,
    /// The function said how often it is tried, so nothing adds to that.
    is_said: bool,
    only: Option<Vec<String>>,
    unless: Option<Vec<String>>,
    /// The longest wait between two attempts.
    longest: Option<Duration>,
    /// Of a step that awaits the undo of another: the other.
    undoes: Option<StepHandle>,
    /// Its reply is read as JSON, and asked for again when it does not fit.
    reads: bool,
    /// What of its answer the function is given.
    part: Option<Part>,
}

/// What of the value a step gave its function is given, or the error it has
/// instead.
type Part = fn(&GateAnswer) -> Gave;

impl Plan {
    /// The record as the log is to have it.
    fn record(self) -> Result<Record, Failure> {
        let mut record = self.asked?;
        let of_retry = [
            ("longest", self.longest.is_some()),
            ("only", self.only.is_some()),
            ("unless", self.unless.is_some()),
        ];
        let said = of_retry.iter().find(|(_, is_said)| *is_said);
        if let (None, Some((word, _))) = (&record.retry, said) {
            return Err(refused(format!(
                "{}: .{word}(..) says how a step is tried again, and this one is tried once: \
                 give it a .retry(..) too",
                self.name
            )));
        }
        if let Some(retry) = &mut record.retry {
            if let Some(longest) = self.longest {
                retry.max_backoff_ms = Some(millis(longest).ok_or_else(not_whole)?);
            }
            retry.only = self.only.or(retry.only.take());
            retry.unless = self.unless;
        }
        check_asked(&record)?;
        Ok(record)
    }
}

/// Which step of a function one is, for [`Flow::undo`](super::Flow::undo):
/// what is left of it once it was awaited or dropped. See [`Step::handle`].
#[derive(Clone)]
pub struct StepHandle {
    pub(super) host: Host,
    /// None until it begins. Of a prompt that is asked again, the last.
    op: Arc<Mutex<Option<usize>>>,
}

impl fmt::Debug for StepHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let id = self.id();
        write!(f, "StepHandle({})", id.as_deref().unwrap_or("not begun"))
    }
}

impl StepHandle {
    fn new(host: Host) -> Self {
        let op = Arc::default();
        Self { host, op }
    }

    /// The step's id in the run's log, once the function has waited for it.
    pub fn id(&self) -> Option<Id> {
        let op = *locked(&self.op);
        self.host.id(op?)
    }
}

/// What a model whose reply did not fit is asked again.
struct Again {
    name: String,
    asked: Record,
    left: u64,
}

enum At {
    Planned(Box<Plan>),
    Begun(usize),
    Gave(usize),
    Over,
}

/// One thing a workflow waits for: `flow.call(charge { card }).await?`.
///
/// It is a future, and begins when it is first polled, so one never awaited
/// never happens. Dropped before it has its answer, as whoever loses a
/// `select!` is, it is let go: its timer or gate is cleared, its child is
/// cancelled, and an answer that comes all the same is recorded and not
/// looked at.
///
/// `K` says whether it [acts](Acts) or [waits](Waits): only what acts can be
/// the [undo](Step::undo) of another.
///
/// # Panics
///
/// When it is changed after it began, such as by a `.retry(..)` between two
/// polls, or awaited again after it gave its answer. The run fails as
/// `threw`.
#[must_use = "a step does nothing until it is awaited"]
pub struct Step<O, K = Acts> {
    host: Host,
    at: At,
    again: Option<Box<Again>>,
    part: Option<Part>,
    handle: Option<StepHandle>,
    of: PhantomData<fn() -> (O, K)>,
}

impl<O, K> fmt::Debug for Step<O, K> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Step({})", self.name())
    }
}

impl<O, K> Step<O, K> {
    pub(super) fn planned(host: Host, name: &str, what: Result<What, Failure>) -> Self {
        let plan = Plan {
            name: name.into(),
            asked: what.map(Record::new),
            is_said: false,
            only: None,
            unless: None,
            longest: None,
            undoes: None,
            reads: false,
            part: None,
        };
        Self {
            host,
            at: At::Planned(Box::new(plan)),
            again: None,
            part: None,
            handle: None,
            of: PhantomData,
        }
    }

    fn name(&self) -> String {
        match &self.at {
            At::Planned(plan) => plan.name.clone(),
            At::Begun(op) | At::Gave(op) => self.host.name(*op),
            At::Over => "over".into(),
        }
    }

    fn plan(mut self, set: impl FnOnce(&mut Plan)) -> Self {
        let At::Planned(plan) = &mut self.at else {
            panic!(
                "{self:?} is changed after it began: say all there is to it before it is awaited"
            )
        };
        set(plan);
        self
    }

    /// One that awaits the undo of that step, and is named for it.
    pub(super) fn undoing(host: Host, step: StepHandle) -> Self {
        let unknown = What::Undo(UndoOf {
            step: String::new(),
        });
        let waits = Self::planned(host, "", Ok(unknown));
        waits.plan(|plan| plan.undoes = Some(step))
    }

    /// Which step this is, to have it [undone](super::Flow::undo) later:
    /// taken before it is awaited, for that uses it up.
    pub fn handle(&mut self) -> StepHandle {
        let handle = self.handle.get_or_insert_with(|| {
            let handle = StepHandle::new(self.host.clone());
            if let At::Begun(op) | At::Gave(op) = self.at {
                *locked(&handle.op) = Some(op);
            }
            handle
        });
        handle.clone()
    }

    fn begin(&mut self, name: String, record: Record) {
        let op = self.host.begin(name, record);
        if let Some(handle) = &self.handle {
            *locked(&handle.op) = Some(op);
        }
        self.at = At::Begun(op);
    }

    pub(super) fn asked(self, set: impl FnOnce(&mut Record) -> Result<(), Failure>) -> Self {
        self.plan(|plan| {
            let asked = plan.asked.as_mut().map_err(|why| why.clone());
            if let Err(why) = asked.and_then(set) {
                plan.asked = Err(why);
            }
        })
    }

    /// Made again by itself, as `retry` says.
    pub(super) fn repeatable(self, retry: Retry) -> Self {
        self.asked(|record| {
            record.idempotent = true;
            record.retry = Some(retry);
            Ok(())
        })
    }

    /// Names the step, in the log and against changes of the code. It is
    /// named for what it calls otherwise, and the second of a name is
    /// `ship-2`. Steps of a loop or a group are best named for what they are
    /// about, which may be any text: in the log it is made an id.
    pub fn named(self, name: impl Into<String>) -> Self {
        self.plan(|plan| plan.name = name.into())
    }

    /// Tries it up to `attempts` times in all, 1,000 at most, waiting
    /// `backoff` before the second and twice as long before each one after,
    /// up to a day or to the [`longest`](Self::longest). A failure that says
    /// it is not retryable ends it, a tool's own too:
    /// `Failure::new("sold-out", "none left").with_retryable(false)`. Name
    /// the codes of one that does not in [`.unless(..)`](Self::unless).
    ///
    /// One that timed out, or whose process died, may have had its effect:
    /// it is tried again only when the step is
    /// [idempotent](Self::idempotent).
    pub fn retry(self, attempts: u32, backoff: Duration) -> Self {
        let retry = millis(backoff).map(|backoff_ms| Retry {
            attempts: attempts.into(),
            backoff_ms,
            max_backoff_ms: None,
            only: None,
            unless: None,
        });
        let step = self.plan(|plan| plan.is_said = true);
        step.asked(|record| {
            record.retry = Some(retry.ok_or_else(not_whole)?);
            Ok(())
        })
    }

    /// The longest wait between two attempts of a step that is tried again,
    /// where doubling would make it longer: see [`retry`](Self::retry). A step
    /// that is tried once fails with it, as `threw`, and so with
    /// [`only`](Self::only) and [`unless`](Self::unless). What
    /// a failure asks to be waited for is waited for all the same: a tool
    /// asks by [`with_retry_after`](Failure::with_retry_after).
    pub fn longest(self, wait: Duration) -> Self {
        self.plan(|plan| plan.longest = Some(wait))
    }

    /// The codes of failures that alone are tried again, of a step that is:
    /// see [`retry`](Self::retry).
    pub fn only<'a>(self, codes: impl IntoIterator<Item = &'a str>) -> Self {
        let codes = codes.into_iter().map(Into::into).collect();
        self.plan(|plan| plan.only = Some(codes))
    }

    /// The codes of failures that are not tried again, even of those that
    /// [`only`](Self::only) names.
    pub fn unless<'a>(self, codes: impl IntoIterator<Item = &'a str>) -> Self {
        let codes = codes.into_iter().map(Into::into).collect();
        self.plan(|plan| plan.unless = Some(codes))
    }

    /// Tries it once and never again: not a prompt that failed, nor an op its
    /// module declares idempotent, which are otherwise. With a
    /// [`retry`](Self::retry) after it, what fails is tried again, and what
    /// may have had its effect is not.
    pub fn once(self) -> Self {
        let step = self.plan(|plan| plan.is_said = true);
        step.asked(|record| {
            record.retry = None;
            record.idempotent = false;
            Ok(())
        })
    }

    /// Says that a repeat does no harm: a call or a child whose process died
    /// is then made again, 3 times in all or as [`retry`](Self::retry) says.
    /// A prompt is idempotent by itself, and so is an op whose module
    /// declares it. A call is not, though its tool be declared so: only the
    /// function knows what it hands the tool to tell a repeat by, such as the
    /// order's id.
    pub fn idempotent(self) -> Self {
        self.plan(|plan| {
            if let Ok(record) = &mut plan.asked {
                record.make_idempotent(plan.is_said);
            }
        })
    }

    /// How long each attempt may take before it fails with `timeout`. The
    /// call is not stopped, and may have its effect yet: its undo is owed.
    ///
    /// One of no whole milliseconds, of none, or of over a hundred years is
    /// refused, and so are such waits elsewhere: the step then fails as
    /// `threw` where it is awaited.
    pub fn timeout(self, wait: Duration) -> Self {
        self.asked(|record| {
            record.timeout_ms = Some(millis(wait).ok_or_else(not_whole)?);
            Ok(())
        })
    }

    /// What takes the step's effect back, should the workflow fail after: a
    /// closure of what the step gave, that answers a tool's arguments.
    ///
    /// ```
    /// use corbits_core::workflow::Given;
    /// use corbits_core::{tool, Failure, Flow};
    ///
    /// /// Charges the card, and answers the payment's number.
    /// #[tool]
    /// async fn charge(cents: u32) -> Result<String, Failure> { Ok("P-1".into()) }
    ///
    /// /// Pays a charge back.
    /// #[tool]
    /// async fn refund(cents: u32, payment: Given<String>) -> Result<(), Failure> { Ok(()) }
    ///
    /// async fn order(flow: Flow, cents: u32) -> Result<(), Failure> {
    ///     let payment = flow
    ///         .call(charge { cents })
    ///         .undo(|payment| refund { cents, payment })
    ///         .await?;
    ///     Err(Failure::new("sold-out", format!("{payment} is paid back")))
    /// }
    /// ```
    ///
    /// | The closure | What it says |
    /// | --- | --- |
    /// | `\|_\| release { order }` | an undo that needs nothing of the step |
    /// | `\|payment\| flow.call(refund { payment }).retry(2, SECOND)` | one with words of its own |
    /// | `\|room\| flow.child(CANCEL, &Cancel { room })` | a child, and so an [op](Flow::call_op) |
    ///
    /// The log keeps the undo with the step, so it is made whatever becomes of
    /// the function, and by any version of it. So the closure runs here, each
    /// time the function does, and before the step is made: it is told what
    /// the step gave as a [`Given`], to hand on whole. A field of that cannot
    /// be picked, for the log names the argument, and has no path into the
    /// output: the tool takes it apart. An undo of a step that gives something
    /// else does not compile, and neither does this:
    ///
    /// ```compile_fail,E0609
    /// # use corbits_core::workflow::Given;
    /// # use corbits_core::{tool, Failure, Flow, Shaped};
    /// # use serde::{Deserialize, Serialize};
    /// # #[derive(Serialize, Deserialize)]
    /// # struct Payment { id: String }
    /// # #[tool] /// Charges.
    /// # async fn charge(cents: u32) -> Result<Payment, Failure> { Err(Failure::new("x", "x")) }
    /// # #[tool] /// Refunds.
    /// # async fn refund(id: String) -> Result<(), Failure> { Ok(()) }
    /// # fn pay(flow: &Flow, cents: u32) {
    /// let _ = flow.call(charge { cents }).undo(|payment| refund { id: payment.id });
    /// # }
    /// ```
    ///
    /// The undos of a workflow run one at a time, that of the step that began
    /// last first. One runs when its step succeeded, and also when nobody
    /// knows whether it did: a call that timed out or was interrupted, and
    /// whatever was dropped under way. So it must do no harm when there is
    /// nothing to undo. It is always [idempotent](Self::idempotent), and tried
    /// up to 10 times where it does not say, from a second apart.
    ///
    /// A function that goes on without the step has it undone at once with
    /// [`Flow::undo`](super::Flow::undo).
    ///
    /// A workflow document has no undo: its `compensate_with` cleans up after
    /// the step that failed.
    ///
    /// The undo of a call dropped under way waits until that call is over,
    /// or its [`timeout`](Self::timeout) has passed once more: a call that
    /// has its effect after that is undone by nobody. What an undo did is
    /// not undone, so one that has an undo itself is refused. So is one that
    /// hands on what the step gave more than once, or within a value: the
    /// step then fails as `threw`, and is not made.
    ///
    /// # Panics
    ///
    /// When this step, or the one the closure answers, was awaited before.
    pub fn undo<U: Undoing>(self, undo: impl FnOnce(Given<O>) -> U) -> Self {
        let undo = written(&Flow(self.host.clone()), undo);
        let step = self.plan(|plan| {
            let is_part = plan.part.is_some() || plan.reads;
            let is_given = matches!(&undo, Ok(undo) if undo.output_as.is_some());
            if is_part && is_given && plan.asked.is_ok() {
                plan.asked = Err(refused(
                    "an undo is given what its step gave as the log has it: say .undo(..) first, \
                     and then how it is read",
                ));
            }
        });
        step.asked(|record| {
            let undo = undo?;
            check_undo(&undo)?;
            record.undo = Some(Box::new(undo));
            Ok(())
        })
    }

    /// The same step, whose value the function is given as a `T`.
    fn giving<T>(mut self) -> Step<T, K> {
        Step {
            host: self.host.clone(),
            at: std::mem::replace(&mut self.at, At::Over),
            again: self.again.take(),
            part: self.part,
            handle: self.handle.take(),
            of: PhantomData,
        }
    }

    fn give(&mut self, cx: &Context<'_>) -> Poll<Gave> {
        if let At::Planned(_) = &self.at {
            if let At::Planned(plan) = std::mem::replace(&mut self.at, At::Over) {
                let (mut name, reads) = (plan.name.clone(), plan.reads);
                let undoes = plan.undoes.clone();
                self.part = plan.part;
                let mut record = match plan.record() {
                    Err(why) => return Poll::Ready(Err(why)),
                    Ok(record) => record,
                };
                if let Some(undoes) = undoes {
                    match self.undone(&undoes, &mut record) {
                        Err(why) => return Poll::Ready(Err(why)),
                        Ok(id) if name.is_empty() => name = format!("undoing-{id}"),
                        Ok(_) => {}
                    }
                }
                if let Err(why) = self.host.check_carried(&name, &record) {
                    return Poll::Ready(Err(why));
                }
                if reads {
                    let most = record.retry.as_ref().map_or(1, |retry| retry.attempts);
                    self.again = Some(Box::new(Again {
                        name: name.clone(),
                        asked: record.clone(),
                        left: most.saturating_sub(1),
                    }));
                }
                self.begin(name, record);
            }
        }
        let At::Begun(op) = self.at else {
            panic!("a step is awaited again after it gave its answer")
        };
        let gave = self.host.poll(op, cx);
        if gave.is_ready() {
            self.at = At::Gave(op);
        }
        gave
    }

    /// Has the record say which step is undone, once it may be.
    fn undone(&self, undoes: &StepHandle, record: &mut Record) -> Result<Id, Failure> {
        if record.undo.is_some() {
            return Err(refused("an undo has no undo"));
        }
        if !self.host.is(&undoes.host) {
            return Err(refused("the step is another run's"));
        }
        let id = undoes.id();
        let id = id.ok_or_else(|| {
            refused("the step to undo had not begun when the function last waited")
        })?;
        self.host.check_undoing(&id)?;
        let step = id.to_string();
        record.what = What::Undo(UndoOf { step });
        Ok(id)
    }

    /// Asks the model again, told `why` its reply was refused. Each time is a
    /// step of its own, `prompt-2`: the log keeps what was said.
    fn asks_again(&mut self, why: &Failure) -> bool {
        let Some(again) = &mut self.again else {
            return false;
        };
        let retry = again.asked.retry.as_ref();
        if again.left == 0 || !retry.is_some_and(|retry| retry.takes(Some(UNEXPECTED))) {
            return false;
        }
        again.left -= 1;
        let mut asked = again.asked.clone();
        if let What::Prompt(prompt) = &mut asked.what {
            prompt.instructions += "\n\nYour last reply was refused: ";
            prompt.instructions += &why.message;
        }
        let name = again.name.clone();
        self.begin(name, asked);
        true
    }
}

impl<O> Step<O> {
    /// Runs the child in the version of this hash, and not in the one the
    /// workflow [holds](crate::Workflow::child): one its runtime has as a
    /// previous director.
    pub fn pinned_to(self, hash: impl Into<String>) -> Self {
        let hash = hash.into();
        self.asked(|record| match &mut record.what {
            What::Child(child) => {
                child.hash = Some(hash);
                Ok(())
            }
            _ => Err(refused("only a child is pinned to a version")),
        })
    }

    /// Its record as an undo has it.
    pub(super) fn into_undo(mut self) -> Result<Record, Failure> {
        let At::Planned(mut plan) = std::mem::replace(&mut self.at, At::Over) else {
            panic!("a step is made an undo after it began")
        };
        let (name, is_said) = (plan.name.clone(), plan.is_said);
        // How it is tried again where it does not say, for what it does say
        // of that, such as by `.unless(..)`, to be about.
        if let (false, Ok(record)) = (is_said, &mut plan.asked) {
            record.make_undo(is_said);
        }
        let mut record = plan.record()?;
        if record.undo.is_some() {
            return Err(refused(format!("the undo {name} has an undo itself")));
        }
        record.make_undo(is_said);
        Ok(record)
    }
}

impl Step<String, Waits> {
    /// Asks this source, or this model, and not the one the workflow
    /// [names](crate::Workflow::source): of a [prompt](super::Flow::prompt)
    /// alone.
    pub fn from_source(self, source: impl Into<InferenceSourceRef>) -> Self {
        let source = source.into();
        self.asked(|record| match &mut record.what {
            What::Prompt(prompt) => {
                prompt.source = source;
                Ok(())
            }
            _ => Err(refused("only a prompt is asked of a source")),
        })
    }
}

impl<K> Step<String, K> {
    /// What it gives read as a `T`: the text as it is, or the JSON in it. A
    /// [prompt](super::Flow::prompt) tells its model so, with the shape of
    /// `T`, and asks again when the reply does not fit: 3 times in all, or as
    /// often as [`retry`](Step::retry) says. The last misfit fails with
    /// `unexpected-output`.
    pub fn read<T: Shaped>(self) -> Step<T, K> {
        let step = self.plan(|plan| {
            if let Ok(Record {
                what: What::Prompt(prompt),
                ..
            }) = &mut plan.asked
            {
                plan.reads = true;
                let schema = T::shape().schema();
                prompt.instructions += "\n\nReply with JSON alone, of this schema: ";
                prompt.instructions += &schema.to_string();
            }
        });
        step.giving()
    }
}

impl Step<GateAnswer, Waits> {
    /// Goes on when they say yes, and fails as [`denied`](super::DENIED), with
    /// their reason, when they do not:
    ///
    /// ```
    /// # use std::time::Duration;
    /// # use corbits_core::{Failure, Flow, Gate};
    /// # const DAY: Duration = Duration::from_secs(86_400);
    /// async fn asks(flow: Flow, (): ()) -> Result<(), Failure> {
    ///     flow.ask(Gate::approval("manager")).timeout(DAY).approved().await
    /// }
    /// ```
    ///
    /// Awaited without this, the step gives the whole [`GateAnswer`], and a
    /// denial is an answer.
    pub fn approved(self) -> Step<(), Waits> {
        self.taking(|answer| {
            let is_yes = answer.is_approved().then_some(Value::Null);
            is_yes.ok_or_else(|| answer.denial())
        })
    }

    /// Reads what they said as a `T`: the value, or the JSON in a text. What
    /// is no `T` fails as `unexpected-output`, and a denial as
    /// [`denied`](super::DENIED), with their reason.
    ///
    /// ```
    /// # use corbits_core::{Failure, Flow, Gate};
    /// async fn asks(flow: Flow, (): ()) -> Result<u32, Failure> {
    ///     flow.ask(Gate::answer("how-many")).read::<u32>().await
    /// }
    /// ```
    pub fn read<T: DeserializeOwned>(self) -> Step<T, Waits> {
        self.taking(GateAnswer::read::<Value>)
    }

    fn taking<T>(self, part: Part) -> Step<T, Waits> {
        self.plan(|plan| plan.part = Some(part)).giving()
    }
}

/// How much of a text that does not fit is told.
const TOLD: usize = 200;

/// What a step gave as an `O`: the value, or the JSON in a text that is none.
fn fitted<O: DeserializeOwned>(value: &Value, step: impl FnOnce() -> String) -> Result<O, Failure> {
    // Most fit, and a replay reads every one again: words are for the rest.
    if let Ok(fits) = read("", value) {
        return Ok(fits);
    }
    let of = format!("the output of step {}", step());
    let misfit = |why: String| Failure::new(UNEXPECTED, why);
    let Value::String(text) = value else {
        return read(&of, value).map_err(|why| misfit(why.to_string()));
    };
    let told: String = text.chars().take(TOLD).collect();
    if let Some(inner) = json_in(text) {
        return read(&of, &inner).map_err(|why| misfit(format!("{why}, in {told:?}")));
    }
    // It repeats the text, so it is asked about no more than is told.
    match read::<O>(&of, &told.into()) {
        Err(why) => Err(misfit(why.to_string())),
        Ok(_) => Err(misfit(format!("{of}: the text does not fit"))),
    }
}

impl<O: DeserializeOwned, K> Future for Step<O, K> {
    type Output = Result<O, Failure>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        loop {
            let Poll::Ready(gave) = self.give(cx) else {
                return Poll::Pending;
            };
            let gave = match self.part {
                None => gave,
                Some(part) => gave.and_then(|gave| part(&fitted(&gave, || self.name())?)),
            };
            let fitted = gave.and_then(|value| match fitted(&value, || self.name()) {
                Err(why) if self.asks_again(&why) => Ok(None),
                fitted => fitted.map(Some),
            });
            if let Some(fitted) = fitted.transpose() {
                return Poll::Ready(fitted);
            }
        }
    }
}

impl<O, K> Drop for Step<O, K> {
    fn drop(&mut self) {
        if let At::Begun(op) = self.at {
            self.host.let_go(op);
        }
    }
}

/// A step nothing can fail: awaited, it gives its `T` with no `?`.
#[derive(Debug)]
#[must_use = "a step does nothing until it is awaited"]
pub struct Sure<T>(pub(super) Step<T, Waits>);

impl<T> Sure<T> {
    /// The step itself, to be [named](Step::named) or given a
    /// [`timeout`](Step::timeout), which it can then fail with.
    pub fn step(self) -> Step<T, Waits> {
        self.0
    }

    /// Names the step: see [`Step::named`].
    pub fn named(self, name: impl Into<String>) -> Self {
        Self(self.0.named(name))
    }
}

impl<T: DeserializeOwned> Future for Sure<T> {
    type Output = T;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        let gave = Pin::new(&mut self.0).poll(cx);
        gave.map(|gave| gave.unwrap_or_else(|why| panic!("{}", why.message)))
    }
}
