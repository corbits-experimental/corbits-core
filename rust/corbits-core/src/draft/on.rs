//! What a director is asked to decide on, with the parts of it a name knows.

use serde_json::Value;

use crate::event::input::MessageInput;
use crate::event::port::InferenceOutput;
use crate::event::shapes::GateAnswer;
use crate::event::{Failure, Intent, ModuleInput, Outcome};
use crate::modules::OpReply;
use crate::names::{ChildReply, SignalReply, ToolReply};

/// What a director is asked about, read from its cause: see [`Draft::on`](super::Draft::on).
///
/// The name in an arm is a pattern, so one spelled otherwise than where it
/// was given is no error: the arm is never taken, and the run waits for good.
/// Write a constant in both places. `#[tool]` makes one, `charge::NAME`, and
/// for the rest it is a line:
///
/// ```
/// use corbits_core::testing::TestRun;
/// use corbits_core::{Agent, DirectorError, DirectorFn, Draft, On};
///
/// const WRITER: &str = "writer";
///
/// fn decide(run: &mut Draft<'_>) -> Result<(), DirectorError> {
///     match run.on() {
///         On::Started => run.start_child(WRITER, &Agent::new("writer"), "Write."),
///         On::ChildReply(WRITER, reply) => run.complete(reply.read::<String>()?),
///         _ => {}
///     }
///     Ok(())
/// }
///
/// let book = DirectorFn::new("demo/book", "1", decide).child(Agent::new("writer"));
/// let mut run = TestRun::start(book, ());
/// run.child_replies(WRITER, "Once upon a time.");
/// assert!(!run.is_stuck());
/// ```
///
/// A [`TestRun`](crate::testing::TestRun) of a director that lacks an arm
/// says which one, once the test asks for what does not come.
#[derive(Debug)]
#[non_exhaustive]
pub enum On<'a> {
    /// The run began. Its input is [`RunState::input`](crate::state::RunState::input).
    Started,
    /// A message came.
    Message(&'a MessageInput),
    /// The signal of this name came: `signal.read(PAID)`. It is told
    /// whether or not the run waits for it. One it does not wait for is also
    /// kept in the state's `signals.unmatched`, until an
    /// [`await_signal`](super::Draft::await_signal) takes it or the run ends: that
    /// it was told of here does not take it.
    Signal(&'a str, SignalReply<'a>),
    /// A person answered the gate of this name, which stays open until
    /// [`Draft::close_gate`](super::Draft::close_gate).
    Answer(&'a str, &'a GateAnswer),
    /// Nobody answered the gate of this name in the time
    /// [`Gate::expires_after`](super::Gate::expires_after) gave.
    Expired(&'a str),
    /// A timer the director set is due.
    Timer(&'a str),
    /// A model replied, or the call of it failed: `reply?.turn.text()`, or
    /// `reply?.read::<Plan>()?` for the JSON in it.
    ///
    /// A process that died during the call leaves the failure `interrupted`:
    /// nobody knows whether it had its effect. Ask again if a second one does
    /// no harm: `Err(why) if why.is_interrupted() => run.infer(..)`.
    ModelReply(Result<&'a InferenceOutput, Failure>),
    /// The tool of this name returned, or the call of it failed:
    /// `reply.read(SHIP)?`. Read it even when the tool gives nothing back,
    /// for nothing else says that it failed.
    ///
    /// A process that died during the call leaves the failure `interrupted`:
    /// nobody knows whether it had its effect. Ask again if a second one does
    /// no harm: `Err(why) if why.is_interrupted() => run.call(..)`.
    ToolReply(&'a str, ToolReply<'a>),
    /// The child run started under this name ended, well or not:
    /// `reply.read::<Quote>()?`.
    ChildReply(&'a str, ChildReply<'a>),
    /// An input of a module came, whether or not the run
    /// [waits](super::Draft::await_input) for it: `input.read(REQUESTED)`.
    ModuleInput(&'a ModuleInput),
    /// A module's op answered: `reply.read(RESERVE)`.
    OpReply(OpReply<'a>),
    /// Another port answered.
    Outcome(&'a Intent, &'a Outcome),
    /// The run is being cancelled, whatever is decided: what the draft
    /// appends is kept, such as a turn, and nothing else can be drafted.
    Cancelled,
}

impl On<'_> {
    /// The arm that takes it, and why a call of it failed, for a test that
    /// prints what its director did not heed.
    pub(crate) fn arm(&self) -> String {
        let failed = |why: &Failure| format!(", which failed: {why}");
        let of = |name: &str, arm: &str, why: Option<&Failure>| {
            let why = why.map(failed).unwrap_or_default();
            format!("On::{arm}({name:?}, reply){why}")
        };
        match self {
            On::Started => "On::Started".into(),
            On::Message(_) => "On::Message(message)".into(),
            On::Signal(name, _) => format!("On::Signal({name:?}, signal)"),
            On::Answer(gate, _) => format!("On::Answer({gate:?}, answer)"),
            On::Expired(gate) => format!("On::Expired({gate:?})"),
            On::Timer(name) => format!("On::Timer({name:?})"),
            On::ModelReply(Ok(_)) => "On::ModelReply(Ok(reply))".into(),
            On::ModelReply(Err(why)) => format!("On::ModelReply(Err(why)): {why}"),
            On::ToolReply(name, reply) => of(name, "ToolReply", reply.answer().err().as_ref()),
            On::ChildReply(name, reply) => {
                of(name, "ChildReply", reply.read::<Value>().err().as_ref())
            }
            On::ModuleInput(input) => {
                format!("On::ModuleInput(input) of {}:{}", input.module, input.name)
            }
            On::OpReply(reply) => {
                let why = reply.raw().err().map(failed).unwrap_or_default();
                format!("On::OpReply(reply) of {}{why}", reply.intent.call.name())
            }
            On::Outcome(intent, _) => {
                format!("On::Outcome(intent, outcome) of {}", intent.call.name())
            }
            On::Cancelled => "On::Cancelled".into(),
        }
    }
}
