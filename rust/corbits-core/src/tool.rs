//! A tool: what a model is offered, and the function that runs it.

use std::error::Error;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::event::port::{self, Empty, ToolsListOutput, ToolsRunInput};
use crate::event::shapes::{
    Object, Pending, ResultBlock, ResultContent, ToolCall, ToolDefinition, ToolResult,
};
use crate::event::Failure;
use crate::modules::Shape;
use crate::names::ToolName;
use crate::ports::driven::{PortContext, Tools};
use crate::sealed::Seal;
use crate::shaped::Shaped;
use crate::values::{read, written, ValueError};

/// How long a tool, or an async function that serves a module's op, may go on
/// once its call is cancelled: the run ended, or this process stops.
///
/// Its [`signal`](PortContext::signal) says so at once. What it answers
/// within this time is recorded, so a tool whose effect landed can say it
/// did. After it, its future is dropped where it waits and the call is
/// recorded `aborted`, which says nothing of the effect: work that must be
/// finished whatever happens goes into a task of its own.
///
/// Nobody waits for it: a cancelled run has ended before its tools are told,
/// and timers fire meanwhile. It is the same in a
/// [`LocalRuntime`](crate::LocalRuntime), an [`Executor`](crate::Executor)
/// and a `Worker`. When the process stops, or its lease on the run is lost,
/// the answer is another's to find out and is not recorded. An adapter of a
/// port of your own gets the same signal and no such limit: it must answer
/// `aborted` itself.
pub const CANCEL_GRACE: Duration = Duration::from_secs(5);

/// What `work` answers, unless it takes longer than [`CANCEL_GRACE`] once
/// `signal` is cancelled. It is dropped then.
pub(crate) async fn within_grace<T>(
    signal: &CancellationToken,
    work: impl Future<Output = Result<T, Failure>>,
) -> Result<T, Failure> {
    let given_up = async {
        signal.cancelled().await;
        tokio::time::sleep(CANCEL_GRACE).await;
    };
    tokio::select! {
        biased;
        done = work => done,
        () = given_up => {
            Err(Failure::new("aborted", "the call was cancelled, and did not answer in time"))
        }
    }
}

type Answered = Pin<Box<dyn Future<Output = Result<ToolAnswer, Failure>> + Send>>;
type Run = dyn Fn(ToolUse) -> Answered + Send + Sync;

/// What a tool's function is given beside the call's arguments.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct ToolUse {
    /// The whole call.
    pub call: ToolCall,
    /// The run and intent it serves, whom the run is for, and `signal`.
    pub context: PortContext,
}

/// What a tool's function answers: text, a JSON object, blocks, or a
/// question for a person.
#[derive(Clone, Debug)]
pub struct ToolAnswer {
    content: ResultContent,
    detail: Option<Value>,
    pending: Option<Pending>,
}

impl ToolAnswer {
    /// Asks a person, who is shown `request`: what they answer is the
    /// call's result.
    pub fn ask(request: impl Into<Value>) -> Self {
        let pending = Pending {
            request: Some(request.into()),
        };
        Self {
            content: "".into(),
            detail: None,
            pending: Some(pending),
        }
    }

    /// The answer with something for the application, never shown to the
    /// model.
    #[must_use]
    pub fn with_detail(self, detail: impl Into<Value>) -> Self {
        Self {
            detail: Some(detail.into()),
            ..self
        }
    }

    pub(crate) fn result(self, call_id: String) -> ToolResult {
        ToolResult {
            detail: self.detail,
            pending: self.pending,
            ..ToolResult::new(call_id, self.content)
        }
    }
}

macro_rules! answers {
    ($($from:ty),+) => {$(
        impl From<$from> for ToolAnswer {
            fn from(content: $from) -> Self {
                Self { content: content.into(), detail: None, pending: None }
            }
        }
    )+};
}

answers!(&str, String, Value, Vec<ResultBlock>);

/// What a tool's function may answer: anything `Serialize`, or a
/// [`ToolAnswer`]. A model reads text as it is, and any other value as its
/// JSON. Sealed: those two are all there are.
#[diagnostic::on_unimplemented(
    message = "a tool cannot answer `{Self}`",
    note = "add `#[derive(Serialize)]`, or answer a `ToolAnswer`"
)]
pub trait ToolOutput: Send {
    #[doc(hidden)]
    fn into_answer(self, _: Seal) -> Result<ToolAnswer, ValueError>;
}

impl<T: Serialize + Send> ToolOutput for T {
    fn into_answer(self, _: Seal) -> Result<ToolAnswer, ValueError> {
        Ok(written("the tool's answer", &self)?.into())
    }
}

// `ToolAnswer` is not `Serialize`, and only this crate could make it so.
impl ToolOutput for ToolAnswer {
    fn into_answer(self, _: Seal) -> Result<ToolAnswer, ValueError> {
        Ok(self)
    }
}

/// Why a tool's function failed: any error, or words.
pub(crate) fn failure(error: impl Into<Box<dyn Error + Send + Sync>>) -> Failure {
    match error.into().downcast::<Failure>() {
        Ok(failure) => *failure,
        Err(error) => Failure {
            code: None,
            ..Failure::caused_by("", &*error)
        },
    }
}

/// A function a [`Tool`] can run: `async fn(Arguments) -> Result<Output, E>`,
/// or one that takes a [`ToolUse`] besides. `Marker` tells the two apart.
/// Sealed: every such function is one already.
#[diagnostic::on_unimplemented(
    message = "`{Self}` is no function a tool can run",
    label = "must be `async fn(Arguments) -> Result<Output, E>`, or take a `ToolUse` second",
    note = "`Output` is `Serialize` or a `ToolAnswer`, `E` any error, `String` or `&str`, and the future `Send`"
)]
pub trait ToolFn<A, O, Marker>: Send + Sync + 'static {
    #[doc(hidden)]
    fn run(&self, arguments: A, given: ToolUse, _: Seal) -> Answered;
}

impl<F, Fut, A, O, E> ToolFn<A, O, (E,)> for F
where
    F: Fn(A) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<O, E>> + Send + 'static,
    O: ToolOutput,
    E: Into<Box<dyn Error + Send + Sync>>,
{
    fn run(&self, arguments: A, _: ToolUse, _: Seal) -> Answered {
        answered(self(arguments))
    }
}

impl<F, Fut, A, O, E> ToolFn<A, O, (E, ToolUse)> for F
where
    F: Fn(A, ToolUse) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<O, E>> + Send + 'static,
    O: ToolOutput,
    E: Into<Box<dyn Error + Send + Sync>>,
{
    fn run(&self, arguments: A, given: ToolUse, _: Seal) -> Answered {
        answered(self(arguments, given))
    }
}

fn answered<O: ToolOutput, E: Into<Box<dyn Error + Send + Sync>>>(
    run: impl Future<Output = Result<O, E>> + Send + 'static,
) -> Answered {
    Box::pin(async move {
        let output = run.await.map_err(failure)?;
        output.into_answer(Seal).map_err(failure)
    })
}

/// A tool: what a model is offered, and the function that runs it. Cloning
/// one is cheap.
///
/// ```
/// use corbits_core::{Shaped, Tool};
/// use serde::Deserialize;
///
/// #[derive(Deserialize, Shaped)]
/// struct Place {
///     /// The city, in English.
///     city: String,
/// }
///
/// async fn weather(place: Place) -> Result<String, std::io::Error> {
///     Ok(format!("snow in {}", place.city))
/// }
///
/// let weather = Tool::new("weather", "The weather in a city now.", weather);
/// assert_eq!(weather.definition().name, "weather");
/// ```
///
/// A call whose arguments do not fit is answered with what is wrong, for the
/// model to correct, and never reaches the function. So is an `Err` of the
/// function; neither fails the run. A [`Failure`] is told whole: its code, and
/// whether and when the call may be made again, which a workflow's
/// [`retry`](crate::workflow::Step::retry) heeds. A text where the argument takes none is
/// read as the JSON in it: a tool's answer that is no object is kept as text,
/// and so an [undo](crate::workflow::Step::undo) is given it.
///
/// What a function closes over is the same for every run it serves, and after
/// a restart it is of whichever tool is held then. Whose run it is therefore
/// belongs in the run's input or principal: a function that takes a
/// [`ToolUse`] beside its arguments reads whom the run is for.
#[derive(Clone)]
pub struct Tool {
    definition: ToolDefinition,
    input: Shape,
    needs_approval: bool,
    run: Arc<Run>,
}

impl fmt::Debug for Tool {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("Tool").field(&self.definition.name).finish()
    }
}

impl Tool {
    /// A tool of one async function, that the model reads `description` to
    /// choose. The arguments' [`Shaped`] is what it is told to send. A
    /// [`ToolName`] for `name` checks the function against the types a
    /// director calls it with.
    ///
    /// # Panics
    ///
    /// When `A` is no object, which is all a model can call a tool with.
    #[track_caller]
    pub fn new<A, O, Marker>(
        name: impl Into<ToolName<A, O>>,
        description: impl Into<String>,
        run: impl ToolFn<A, O, Marker>,
    ) -> Self
    where
        A: DeserializeOwned + Shaped + 'static,
        O: 'static,
        Marker: 'static,
    {
        let name = name.into().as_str();
        let run = move |given: ToolUse| {
            let arguments = Value::Object(given.call.arguments.clone());
            match read(&format!("arguments for {name}"), &arguments) {
                Ok(arguments) => run.run(arguments, given, Seal),
                Err(why) => Box::pin(async move { Err(failure(why)) }) as Answered,
            }
        };
        Self::made(name.into(), description.into(), A::shape(), Arc::new(run))
    }

    /// A tool whose arguments are of a shape known only when the program
    /// runs. The function finds them in [`ToolUse::call`].
    ///
    /// # Panics
    ///
    /// When `input` is not the shape of an object.
    #[track_caller]
    pub fn with_shape<Fut, O, E>(
        name: impl Into<String>,
        description: impl Into<String>,
        input: impl Into<Shape>,
        run: impl Fn(ToolUse) -> Fut + Send + Sync + 'static,
    ) -> Self
    where
        Fut: Future<Output = Result<O, E>> + Send + 'static,
        O: ToolOutput,
        E: Into<Box<dyn Error + Send + Sync>>,
    {
        let run = move |given| answered(run(given));
        Self::made(name.into(), description.into(), input.into(), Arc::new(run))
    }

    #[track_caller]
    fn made(name: String, description: String, input: Shape, run: Arc<Run>) -> Self {
        let input_schema = match input.written() {
            Value::Object(schema) if schema.get("type").is_some_and(|t| t == "object") => schema,
            other => panic!("the input of tool {name} must be an object, not {other}"),
        };
        Self {
            definition: ToolDefinition {
                name,
                description,
                input_schema,
            },
            input,
            needs_approval: false,
            run,
        }
    }

    /// The tool, which an [`Agent`](crate::Agent) runs only once a person
    /// approved the call at a gate.
    #[must_use]
    pub fn needs_approval(self) -> Self {
        Self {
            needs_approval: true,
            ..self
        }
    }

    pub(crate) fn is_held(&self) -> bool {
        self.needs_approval
    }

    /// The tool as a model is offered it.
    pub fn definition(&self) -> &ToolDefinition {
        &self.definition
    }

    /// Runs a call. A tool that fails answers a result that says so. Once the
    /// call's `signal` is cancelled the function has [`CANCEL_GRACE`] to
    /// answer, and is dropped where it waits after that.
    pub async fn call(&self, call: ToolCall, context: PortContext) -> ToolResult {
        let id = call.id.clone();
        let ran = self.run(call, context).await;
        ran.unwrap_or_else(|why| failed_result(id, why))
    }

    /// As [`call`](Self::call), but a call that was cancelled before it did
    /// anything to tell of is the port's `aborted` failure, not a result.
    async fn run(&self, mut call: ToolCall, context: PortContext) -> Result<ToolResult, Failure> {
        let issues = self.issues(&call.arguments);
        let id = call.id.clone();
        if !issues.is_empty() {
            let Some(arguments) = self.with_texts_read(&call.arguments, issues.len()) else {
                let why = format!("arguments for {}: {}", call.name, issues.join("; "));
                return Ok(error_result(id, why));
            };
            call.arguments = arguments;
        }
        let signal = context.signal.clone();
        match within_grace(&signal, (self.run)(ToolUse { call, context })).await {
            Ok(answer) => Ok(answer.result(id)),
            Err(why) if signal.is_cancelled() && why.code() == Some("aborted") => Err(why),
            Err(why) => Ok(failed_result(id, why)),
        }
    }

    fn issues(&self, arguments: &Object) -> Vec<String> {
        self.input.issues(&Value::Object(arguments.clone()))
    }

    /// The arguments, of which `wrong` things are wrong, with each text that
    /// mends one read as the JSON in it, if nothing is wrong with them then.
    fn with_texts_read(&self, arguments: &Object, mut wrong: usize) -> Option<Object> {
        let mut read = arguments.clone();
        for (name, value) in arguments {
            let Some(Ok(inner)) = value.as_str().map(serde_json::from_str) else {
                continue;
            };
            read.insert(name.clone(), inner);
            let left = self.issues(&read).len();
            if left < wrong {
                wrong = left;
            } else {
                read.insert(name.clone(), value.clone());
            }
        }
        (wrong == 0).then_some(read)
    }
}

/// A failure in words alone, for a model to read.
pub(crate) fn error_result(call_id: String, message: String) -> ToolResult {
    ToolResult {
        is_error: Some(true),
        ..ToolResult::new(call_id, message.into())
    }
}

/// What a tool failed with, told whole.
pub(crate) fn failed_result(call_id: String, why: Failure) -> ToolResult {
    // An error that says no more than its words is told by them alone.
    let is_words = (&why.code, why.retryable, why.retry_after_ms) == (&None, None, None);
    ToolResult {
        error: (!is_words).then(|| why.clone().into()),
        ..error_result(call_id, why.message)
    }
}

/// A call nobody waits for any more is not begun.
fn unless_cancelled(context: &PortContext) -> Result<(), Failure> {
    if context.signal.is_cancelled() {
        return Err(Failure::new(
            "aborted",
            "the call was cancelled before it began",
        ));
    }
    Ok(())
}

/// The port as a runtime serves it to a director that carries `tools`, for
/// the conformance harness. No part of the API.
#[doc(hidden)]
pub fn port_of(tools: Vec<Tool>) -> impl Tools {
    struct Given(Vec<Tool>);

    #[async_trait::async_trait]
    impl Tools for Given {
        async fn run(
            &self,
            input: ToolsRunInput,
            mut context: PortContext,
        ) -> Result<port::ToolOutput, Failure> {
            context.carried.clone_from(&self.0);
            Carried { rest: None }.run(input, context).await
        }

        async fn list(
            &self,
            input: Empty,
            mut context: PortContext,
        ) -> Result<ToolsListOutput, Failure> {
            context.carried.clone_from(&self.0);
            Carried { rest: None }.list(input, context).await
        }
    }

    Given(tools)
}

/// The tools each run's own director carries, as a port: a tool one director
/// carries is never another's to run.
pub(crate) struct Carried {
    /// What serves the tools no director carries.
    pub rest: Option<Arc<dyn Tools>>,
}

#[async_trait::async_trait]
impl Tools for Carried {
    async fn run(
        &self,
        input: ToolsRunInput,
        context: PortContext,
    ) -> Result<port::ToolOutput, Failure> {
        unless_cancelled(&context)?;
        let call = &input.call;
        let mut tools = context.carried.iter();
        if let Some(tool) = tools.find(|t| t.definition.name == call.name).cloned() {
            let result = tool.run(input.call, context).await?;
            return Ok(port::ToolOutput { result });
        }
        if let Some(rest) = &self.rest {
            return rest.run(input, context).await;
        }
        let why = format!(
            "unknown tool: {}: give it to the director that calls it by `.tool(..)`, or to the \
             builder by `.tools(..)`",
            call.name
        );
        let result = failed_result(input.call.id, Failure::new("not-found", why));
        Ok(port::ToolOutput { result })
    }

    async fn list(&self, input: Empty, context: PortContext) -> Result<ToolsListOutput, Failure> {
        unless_cancelled(&context)?;
        let mut tools: Vec<ToolDefinition> = Vec::new();
        for tool in &context.carried {
            if !tools.iter().any(|held| held.name == tool.definition.name) {
                tools.push(tool.definition.clone());
            }
        }
        if let Some(rest) = &self.rest {
            let listed = rest.list(input, context).await?.tools;
            let new = |t: &ToolDefinition| !tools.iter().any(|held| held.name == t.name);
            let new: Vec<_> = listed.into_iter().filter(new).collect();
            tools.extend(new);
        }
        Ok(ToolsListOutput { tools })
    }
}
