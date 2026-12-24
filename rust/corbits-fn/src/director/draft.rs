//! A `decide` that is told what happened and writes down what to do.

use serde::de::DeserializeOwned;
use serde::Serialize;

use super::{Arguments, Cause, Command, Event, Failure, Outcome, State, ToolName};

/// What a director is asked about: see [`Draft::on`] and [`Cause::on`].
#[derive(Clone, Copy, Debug)]
#[non_exhaustive]
pub enum On<'a> {
    /// The run began. Its input is [`Draft::input`].
    Started,
    /// The tool of this name returned, or the call of it failed:
    /// `reply.read(SHIP)`.
    ToolReply(&'a str, &'a Outcome),
    /// Another port answered: `On::Outcome("outcome.inference.complete", _)`.
    Outcome(&'a str, &'a Outcome),
    /// The run took an input of this kind: `On::Input("input.timer", _)`.
    Input(&'a str, &'a Event),
    /// The run is being cancelled, whatever is decided.
    Cancelled,
}

impl Cause {
    /// What is decided on, by name.
    ///
    /// The tool of a [`ToolReply`](On::ToolReply) is `""` when a test left
    /// the call out of the cause it made. A host gives every call.
    #[must_use]
    pub fn on(&self) -> On<'_> {
        match self {
            Self::Started { .. } => On::Started,
            Self::Input { event } if event.kind == "input.cancel" => On::Cancelled,
            Self::Input { event } => On::Input(&event.kind, event),
            Self::Outcome { event } if event.kind == "outcome.tools.run" => {
                On::ToolReply(event.call()["name"].as_str().unwrap_or_default(), event)
            }
            Self::Outcome { event } => On::Outcome(&event.kind, event),
        }
    }
}

/// What a `decide` writes its decisions into, in order.
///
/// A value that cannot be written, such as an integer past 2^53, is the error
/// of the whole `decide`, so no call here needs a `?`. After an error nothing
/// of the draft is done.
#[derive(Debug)]
pub struct Draft<'a> {
    state: &'a State,
    cause: &'a Cause,
    commands: Vec<Command>,
    error: Option<Failure>,
}

impl<'a> Draft<'a> {
    /// An empty draft, which a test hands to its `decide`.
    #[must_use]
    pub fn new(state: &'a State, cause: &'a Cause) -> Self {
        Self {
            state,
            cause,
            commands: Vec::new(),
            error: None,
        }
    }

    /// What is decided on.
    #[must_use]
    pub fn on(&self) -> On<'a> {
        self.cause.on()
    }

    /// The run's input, as the type it is read as: see [`State::input`].
    ///
    /// # Errors
    ///
    /// Why the input is no `T`.
    pub fn input<T: DeserializeOwned>(&self) -> Result<T, Failure> {
        self.state.input()
    }

    /// Calls the tool these are the arguments of: `run.call(Reserve { item })`.
    /// [`On::ToolReply`] says what it returned.
    #[allow(clippy::needless_pass_by_value)] // As a call of the tool reads.
    pub fn call<A: Arguments>(&mut self, arguments: A) {
        self.call_tool(A::TOOL, &arguments);
    }

    /// Calls a tool by its name, one that takes no arguments with `&()`.
    /// [`On::ToolReply`] says what it returned.
    pub fn call_tool<A: Serialize, O>(&mut self, tool: ToolName<A, O>, arguments: &A) {
        let id = format!("{tool}-{}-{}", self.state.head, self.commands.len());
        self.call_tool_as(&id, tool, arguments);
    }

    /// Calls a tool under a call id of your own, which a run uses once: for
    /// two calls of one tool at a time, told apart by [`Outcome::call`].
    pub fn call_tool_as<A: Serialize, O>(
        &mut self,
        call: &str,
        tool: ToolName<A, O>,
        arguments: &A,
    ) {
        self.write(Command::call_tool(call, tool, arguments));
    }

    /// Ends the run with this output.
    #[allow(clippy::needless_pass_by_value)] // As it reads, and as Core has it.
    pub fn complete(&mut self, output: impl Serialize) {
        self.write(Command::complete(&output));
    }

    /// Ends the run as failed.
    pub fn fail(&mut self, error: impl Into<Failure>) {
        self.push(Command::fail(error));
    }

    /// Adds a command as it is: for what no method here writes.
    pub fn push(&mut self, command: impl Into<Command>) {
        self.commands.push(command.into());
    }

    fn write(&mut self, command: Result<Command, Failure>) {
        match command {
            Ok(command) => self.push(command),
            Err(why) => drop(self.error.get_or_insert(why)),
        }
    }

    /// What the `decide` answers. An empty draft waits for the next cause.
    ///
    /// # Errors
    ///
    /// The first thing that could not be written.
    pub fn finish(self) -> Result<Vec<Command>, Failure> {
        self.error.map_or(Ok(self.commands), Err)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{from_value, json, to_value, Value};

    use super::*;

    const LOOK: ToolName<(), u32> = ToolName::new("look");

    fn state() -> State {
        from_value(json!({ "head": 4, "status": { "trigger": { "payload": 7 } } })).unwrap()
    }

    fn cause(cause: Value) -> Cause {
        from_value(cause).unwrap()
    }

    fn answered(kind: &str, input: &Value) -> Cause {
        cause(json!({
            "type": "outcome",
            "event": { "kind": kind, "data": { "intentId": "i", "result": { "ok": true } } },
            "intent": { "data": { "input": input } },
        }))
    }

    #[test]
    fn says_what_happened_by_name() {
        let input = |kind| cause(json!({ "type": "input", "event": { "kind": kind } }));
        assert!(matches!(
            cause(json!({ "type": "started" })).on(),
            On::Started
        ));
        assert!(matches!(input("input.cancel").on(), On::Cancelled));
        assert!(matches!(
            input("input.timer").on(),
            On::Input("input.timer", _)
        ));
        let call = json!({ "call": { "id": "look-1", "name": "look" } });
        let returned = answered("outcome.tools.run", &call);
        let On::ToolReply("look", reply) = returned.on() else {
            panic!("a tool's reply")
        };
        assert_eq!(reply.call()["id"], "look-1");
        assert!(matches!(
            answered("outcome.tools.run", &Value::Null).on(),
            On::ToolReply("", _)
        ));
        assert!(matches!(
            answered("outcome.inference.complete", &Value::Null).on(),
            On::Outcome("outcome.inference.complete", _)
        ));
    }

    #[test]
    fn names_each_call_anew() {
        let (state, cause) = (state(), cause(json!({ "type": "started" })));
        let mut run = Draft::new(&state, &cause);
        run.call_tool(LOOK, &());
        run.call_tool(LOOK, &());
        run.call_tool_as("mine", LOOK, &());
        let commands = to_value(run.finish().unwrap()).unwrap();
        let ids = [0, 1, 2].map(|n| commands[n]["input"]["call"]["id"].clone());
        assert_eq!(ids, ["look-4-0", "look-4-1", "mine"]);
        assert_eq!(commands[0]["input"]["call"]["arguments"], json!({}));
    }

    #[test]
    fn ends_with_the_first_thing_that_could_not_be_written() {
        let (state, cause) = (state(), cause(json!({ "type": "started" })));
        let mut run = Draft::new(&state, &cause);
        run.complete(u64::MAX);
        run.fail(Failure::new("mine", "no"));
        let why = run.finish().unwrap_err();
        assert!(why
            .message
            .starts_with("the run's output: 18446744073709551615"));
        assert_eq!(why.code(), None);
    }
}
