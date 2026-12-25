//! What a workflow's function does things through.

use std::fmt;
use std::future::Future;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::book::millis;
use super::group::{race, Either};
use super::host::Host;
use super::record::{
    Call, Child, Gate as Question, Input, Op, Prompt, Retry, Signal, Sleep, UndoOf, Until, What,
};
use super::refused::{not_whole, refused};
use super::step::{Acts, Step, StepHandle, Sure, Waits};
use crate::arguments::Arguments;
use crate::director::{Command, Gate};
use crate::event::decision::GateOpened;
use crate::event::shapes::GateAnswer;
use crate::event::{Failure, IsoTime};
use crate::modules::{InputName, OpName};
use crate::names::{written, DirectorName, SignalName, ToolName, ValueError};
use crate::runs::NamesDirector;

/// What a workflow's function does things through. Cloning it is cheap, and
/// gives the same one: hand it on to functions of your own.
///
/// What it gives is a [`Step`], which begins when it is first awaited.
///
/// A step belongs to the workflow's own function. One awaited in a task it
/// spawned, which the log would not know of, panics there, and the function
/// that waits for the task fails as `not-a-step`.
#[derive(Clone)]
pub struct Flow(pub(super) Host);

impl fmt::Debug for Flow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Flow")
    }
}

#[allow(clippy::needless_pass_by_value, reason = "map_err hands it over")]
fn no_value(why: ValueError) -> Failure {
    refused(why.to_string())
}

impl Flow {
    fn step<O, K>(&self, name: &str, what: Result<What, Failure>) -> Step<O, K> {
        Step::planned(self.0.clone(), name, what)
    }

    /// The run's id, for an id of your own that no other run has.
    pub fn run_id(&self) -> &str {
        self.0.run_id()
    }

    /// Calls the tool these are the arguments of:
    /// `flow.call(charge { cents }).await?`. One whose process died fails as
    /// `interrupted`, and is made again only where the step says that a
    /// repeat does [no harm](Step::idempotent).
    #[allow(clippy::needless_pass_by_value)] // As a call of the tool reads.
    pub fn call<A: Arguments>(&self, arguments: A) -> Step<A::Output> {
        self.call_tool(A::TOOL, &arguments)
    }

    /// Calls a tool by its name.
    pub fn call_tool<A: Serialize, O>(
        &self,
        tool: impl Into<ToolName<A, O>>,
        arguments: &A,
    ) -> Step<O> {
        let tool = tool.into();
        let with = tool.arguments(arguments).map_err(no_value);
        let tool = tool.as_str();
        let call = with.map(|with| {
            let tool = tool.into();
            What::Call(Call { tool, with })
        });
        self.step(tool, call)
    }

    /// Calls an op of a module, under one key however often the step is tried,
    /// for the module's port to make its effect once by. An op the module
    /// declares idempotent is made again when its process died.
    ///
    /// It is refused, and never sent, as
    /// [`not-carried`](super::NOT_CARRIED) where the workflow was not given
    /// the module and the log does not hold the step, and as [`invalid-arguments`](super::INVALID_ARGUMENTS)
    /// where that does not take this input.
    pub fn call_op<I: Serialize, O>(&self, op: OpName<I, O>, input: &I) -> Step<O> {
        let call = op.call(None, input).map_err(no_value);
        let call = call.and_then(|command| match command {
            Command::ModuleCall {
                module, op, input, ..
            } => Ok(What::Op(Op {
                module,
                op,
                with: Some(input),
            })),
            _ => Err(refused("an op is called")),
        });
        let is_repeatable = matches!(&call, Ok(What::Op(op)) if self.0.carried().is_idempotent(op));
        let step = self.step::<O, Acts>(op.as_str(), call);
        if is_repeatable {
            return step.repeatable(Retry::of_interrupted());
        }
        step
    }

    /// Runs a child and waits for what it completes with, in the version the
    /// workflow holds: see [`Workflow::child`](crate::Workflow::child).
    ///
    /// One that fails undid what it did. So does one still at work when this
    /// workflow fails or is stopped: it is asked to stop, and the undos here
    /// wait for it, or for the step's [`timeout`](Step::timeout) once more.
    /// One that is let go otherwise, or timed out, is cancelled, which undoes
    /// nothing: give it an [undo](Step::undo). That is made too when someone
    /// else cancels the child, or when it fails as `not-undone`.
    ///
    /// The step is named for the last part of the child's id, `hotel` for
    /// `travel/hotel`: see [`Step::named`].
    ///
    /// The input is a `&I`, or a `&str` where the name says `String`.
    ///
    /// A child the workflow was not given is refused as
    /// [`not-carried`](super::NOT_CARRIED), unless the log holds the step.
    pub fn child<T, O, I>(&self, child: DirectorName<T, O>, input: &I) -> Step<O>
    where
        DirectorName<T, O>: NamesDirector<I>,
        I: Serialize + ?Sized,
    {
        let director = child.as_ref();
        let with = written(&format!("the input of {director}"), input).map_err(no_value);
        let child = with.map(|with| {
            What::Child(Child {
                director: director.into(),
                hash: self.0.child_hash(director),
                with: Some(with),
            })
        });
        // By the last part of the ref, as a person calls it: `hotel` for
        // `travel/hotel`.
        let name = director.rsplit('/').next().unwrap_or(director);
        self.step(name, child)
    }

    /// Has what a step did taken back now, by the [undo](Step::undo) it was
    /// given, and waits until it is: of a step that completed, or that was
    /// dropped under way and may have had its effect all the same.
    ///
    /// ```
    /// # use std::time::Duration;
    /// # use corbits_core::{tool, Failure, Flow};
    /// # #[tool] /// Books.
    /// # async fn book(hotel: String) -> Result<String, Failure> { Ok("B-1".into()) }
    /// # #[tool] /// Cancels.
    /// # async fn cancel(hotel: String) -> Result<(), Failure> { Ok(()) }
    /// async fn stay(flow: Flow, (first, second): (String, String)) -> Result<String, Failure> {
    ///     let booking = flow.call(book { hotel: first.clone() });
    ///     let mut booking = booking.undo(|_| cancel { hotel: first });
    ///     let handle = booking.handle();
    ///     match flow.within(Duration::from_secs(60), booking).await {
    ///         Ok(booked) => booked,
    ///         Err(_too_slow) => {
    ///             flow.undo(&handle).await?;
    ///             flow.call(book { hotel: second }).await
    ///         }
    ///     }
    /// }
    /// ```
    ///
    /// The undo is made once, whoever asks for it, and not again when the
    /// workflow fails. It gives what the undo gave, or `null` where nothing
    /// was done that would need one, and fails as `unread` where it was made
    /// and what it gave has been erased since. A step not begun, still awaited
    /// or with no undo is refused, and fails as `threw`.
    pub fn undo(&self, step: &StepHandle) -> Step<Value, Waits> {
        Step::undoing(self.0.clone(), step.clone())
    }

    /// As [`undo`](Self::undo), of the step with this id in the log.
    #[doc(hidden)]
    pub fn undo_named(&self, step: &str) -> Step<Value, Waits> {
        let undoing = UndoOf { step: step.into() };
        let known = self.0.check_undoing(step);
        self.step(
            &format!("undoing-{step}"),
            known.map(|()| What::Undo(undoing)),
        )
    }

    /// Asks a model once: `instructions` are its system prompt. It is asked
    /// up to 3 times when it fails in a way that may pass, or as often as
    /// [`Step::retry`] says.
    pub fn prompt(
        &self,
        instructions: impl Into<String>,
        about: impl Into<String>,
    ) -> Step<String, Waits> {
        let prompt = What::Prompt(Prompt {
            source: self.0.source(),
            instructions: instructions.into(),
            about: about.into(),
        });
        let step = self.step::<_, Waits>("prompt", Ok(prompt));
        step.repeatable(Retry::usual())
    }

    /// Asks a person, and waits. A gate that expires fails the step with
    /// `timeout`. A denial is an answer, and not a failure, but where the step
    /// is to be [`approved`](Step::approved) or [read](Step::read).
    ///
    /// The person is shown the gate's [`request`](Gate::request), or its
    /// [`reason`](Gate::reason) where that is all it says.
    pub fn ask(&self, gate: Gate) -> Step<GateAnswer, Waits> {
        let question = |asked: GateOpened| {
            if asked.call.is_some() {
                return Err(refused("a workflow's gate holds back no call"));
            }
            let request = match (asked.request, asked.reason) {
                (Some(_), Some(_)) => {
                    let why = "a workflow's gate has a request or a reason, and not both: \
                               say in the request why it is asked";
                    return Err(refused(why));
                }
                (request, reason) => request.or(reason.map(Into::into)),
            };
            Ok(What::Gate(Question {
                gate_type: asked.gate_type,
                request,
            }))
        };
        let name = gate.opened.as_ref().ok().map(|asked| asked.gate_id.clone());
        let asked = gate.opened.map_err(refused).and_then(question);
        let step = self.step(name.as_deref().unwrap_or("gate"), asked);
        match gate.expires_after {
            Some(wait) => step.timeout(wait),
            None => step,
        }
    }

    /// Waits for a signal. One that came before it was waited for counts.
    pub fn signal<T>(&self, signal: SignalName<T>) -> Step<T, Waits> {
        self.signalled(signal, None)
    }

    /// Waits for a signal with this correlation id.
    pub fn signal_of<T>(&self, signal: SignalName<T>, id: impl Into<String>) -> Step<T, Waits> {
        self.signalled(signal, Some(id.into()))
    }

    fn signalled<T>(&self, signal: SignalName<T>, of: Option<String>) -> Step<T, Waits> {
        let name = signal.as_str().to_string();
        self.step(signal.as_str(), Ok(What::Signal(Signal { name, of })))
    }

    /// Waits for the next message. Those nobody waited for are kept, and
    /// given in the order they came. Of several that wait, the one that began
    /// to first is given it. A message that holds a value and no text is
    /// [read](Step::read) as that.
    pub fn message(&self) -> Step<String, Waits> {
        self.step("message", Ok(What::Message {}))
    }

    /// Waits for an input of a module. Those that came before are kept, and
    /// given in the order they came.
    pub fn receive<T>(&self, input: InputName<T>) -> Step<T, Waits> {
        let kind = input.kind();
        self.step("input", Ok(What::Input(Input { kind })))
    }

    /// Waits this long. The wait outlives the process. One of over a hundred
    /// years, or of no whole milliseconds, is refused and fails the workflow.
    pub fn sleep(&self, wait: Duration) -> Sure<()> {
        let sleep = millis(wait).map(|ms| What::Sleep(Sleep { ms }));
        Sure(self.step("sleep", sleep.ok_or_else(not_whole)))
    }

    /// Waits until then; not at all when that is past.
    pub fn sleep_until(&self, at: IsoTime) -> Sure<()> {
        Sure(self.step("sleep", Ok(What::Until(Until { at }))))
    }

    /// The time, which the log keeps.
    pub fn now(&self) -> Sure<IsoTime> {
        Sure(self.step("now", Ok(What::Now {})))
    }

    /// Waits for `what`, but no longer than `wait`: then it is dropped, and
    /// fails with `timeout`. [`Step::timeout`] limits one step's attempts.
    ///
    /// # Errors
    ///
    /// As above.
    pub fn within<T>(
        &self,
        wait: Duration,
        what: impl Future<Output = T>,
    ) -> impl Future<Output = Result<T, Failure>> {
        let sleep = self.sleep(wait);
        async move {
            match race(what, sleep).await {
                Either::Left(gave) => Ok(gave),
                Either::Right(()) => {
                    let ms = wait.as_millis();
                    Err(Failure::new("timeout", format!("not done within {ms} ms")))
                }
            }
        }
    }
}
