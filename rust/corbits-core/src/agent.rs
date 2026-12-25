//! An agent: the director of a conversation between a person, a model and
//! tools.

mod opening;
mod turning;

use std::num::NonZeroU64;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};

use crate::director::{Cause, Command, Director, DirectorError};
use crate::draft::Draft;
use crate::event::number::JsNumber;
use crate::event::shapes::{InferenceOptions, InferenceSourceRef};
use crate::hex;
use crate::json::jcs;
use crate::sha256::sha256;
use crate::state::RunState;
use crate::tool::Tool;

use turning::Turning;

/// The version of the loop in `Turning`, part of every agent's hash: raise it with
/// any change to what the loop decides.
const LOOP: &str = "agent-1";

/// An agent: a model with instructions and tools, that answers a message or
/// holds a conversation. It is a [`Director`] like any other.
///
/// ```
/// use corbits_core::Agent;
///
/// let agent = Agent::new("support")
///     .system_prompt("Help the customer. Be brief.")
///     .conversation();
/// ```
///
/// Before it runs a tool a model asked for, it asks the access port, whose
/// `ask` opens an approval gate. It runs a tool only when it was offered,
/// tells the model what failed, asks again after a failure that may pass,
/// and ends a run that takes more than [`max_turns`](Self::max_turns).
///
/// # What a run opens on
///
/// The run's input is what a person said first:
///
/// - text, or a list of text and media blocks, as it is;
/// - `{ "content": .., "conversation": [..] }`, either or both and nothing
///   beside them: earlier [`Turn`](crate::event::shapes::Turn)s, say another run's, and then `content`.
///   Any other form of it fails the run as `invalid-trigger`;
/// - any other value, as its JSON.
///
/// A [`conversation`](Self::conversation) started with `()` waits for its
/// first message.
///
/// # What it does not do
///
/// It decides as the TypeScript SDK's `defineAgent` does, but for this: it
/// offers the tools it is given and lists none of a tools port, it does not
/// compact a conversation, so one the model finds too long fails the run with
/// the model's `context-overflow`, and it has no `before`, `after` and `show`.
///
/// For those, wrap it in a type of your own that implements
/// [`Director`]: look at the cause in `decide` and then have
/// the agent decide, and pass on its `tools`, `modules` and `asks_model`. Its
/// `hash` goes into yours. The examples `a-handoff` and `compaction` do so. A
/// loop that is all your own is a [`DirectorFn`](crate::DirectorFn).
#[derive(Clone, Debug)]
pub struct Agent {
    id: String,
    source: InferenceSourceRef,
    options: InferenceOptions,
    tools: Vec<Tool>,
    max_turns: u64,
    open: bool,
    attempts: u32,
    backoff: Duration,
    gate_timeout: Option<Duration>,
    hash: OnceLock<String>,
}

impl Agent {
    /// An agent runs are started of as `id`: lowercase letters, digits, `-`
    /// and `/`. It has no tools, answers once, takes at most 50 turns to,
    /// and asks a failing model 3 times.
    ///
    /// The id may be a [`DirectorName`](crate::DirectorName). Its types are not
    /// checked here: an agent answers text, whatever the name says of it.
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            source: "default".into(),
            options: InferenceOptions::default(),
            tools: Vec::new(),
            max_turns: 50,
            open: false,
            attempts: 3,
            backoff: Duration::from_secs(1),
            gate_timeout: None,
            hash: OnceLock::new(),
        }
    }

    fn set(mut self, set: impl FnOnce(&mut Self)) -> Self {
        set(&mut self);
        self.hash = OnceLock::new();
        self
    }

    /// What the model is told before the conversation.
    pub fn system_prompt(self, prompt: impl Into<String>) -> Self {
        let prompt = prompt.into();
        self.set(|agent| agent.options.system_prompt = Some(prompt))
    }

    /// Offers the model a tool.
    ///
    /// # Panics
    ///
    /// When it has a tool of that name.
    #[track_caller]
    pub fn tool(self, tool: Tool) -> Self {
        let name = &tool.definition().name;
        let twice = self.tools.iter().any(|t| t.definition().name == *name);
        assert!(!twice, "agent {}: two tools are named {name}", self.id);
        self.set(|agent| agent.tools.push(tool))
    }

    /// The model asked for; the inference adapter's own choice otherwise.
    pub fn model(self, model: impl Into<String>) -> Self {
        let model = model.into();
        self.set(|agent| agent.source.model = Some(model))
    }

    /// Which of the inference adapter's sources is asked, by its id, or by an
    /// [`InferenceSourceRef`] that names a model too.
    pub fn source(self, source: impl Into<InferenceSourceRef>) -> Self {
        let source = source.into();
        self.set(|agent| agent.source = source)
    }

    /// The most tokens a reply may hold, thinking included.
    ///
    /// # Panics
    ///
    /// When it is 0.
    #[track_caller]
    pub fn max_tokens(self, tokens: u64) -> Self {
        let most = NonZeroU64::new(tokens);
        assert!(
            most.is_some(),
            "agent {}: max_tokens must be at least 1",
            self.id
        );
        self.options(|options| options.max_tokens = most)
    }

    /// How freely the model picks its words: 0 for the likeliest, and as far up
    /// as the model takes.
    ///
    /// # Panics
    ///
    /// When it is less than 0, or no finite number.
    #[track_caller]
    pub fn temperature(self, temperature: f64) -> Self {
        let read = JsNumber::try_from(temperature).ok();
        let read = read.filter(|_| temperature >= 0.0);
        assert!(
            read.is_some(),
            "agent {}: temperature must be a number of at least 0, was {temperature}",
            self.id
        );
        self.options(|options| options.temperature = read)
    }

    /// How else the model is asked: whether it thinks first, its effort.
    pub fn options(self, set: impl FnOnce(&mut InferenceOptions)) -> Self {
        self.set(|agent| set(&mut agent.options))
    }

    /// Holds a conversation: a run rests after a reply, for the next
    /// message, and ends when it is cancelled.
    pub fn conversation(self) -> Self {
        self.set(|agent| agent.open = true)
    }

    /// The most turns the model takes to answer one message.
    ///
    /// # Panics
    ///
    /// When it is 0.
    #[track_caller]
    pub fn max_turns(self, turns: u64) -> Self {
        assert!(turns > 0, "agent {}: max_turns must be at least 1", self.id);
        self.set(|agent| agent.max_turns = turns)
    }

    /// How often a model is asked that fails in a way that may pass, and
    /// the wait before the second time, doubled for each one after.
    ///
    /// # Panics
    ///
    /// When `attempts`, which counts the first, is 0.
    #[track_caller]
    pub fn retry(self, attempts: u32, backoff: Duration) -> Self {
        let id = &self.id;
        assert!(attempts > 0, "agent {id}: retry needs at least 1 attempt");
        self.set(|agent| (agent.attempts, agent.backoff) = (attempts, backoff))
    }

    /// How long a person has to answer a gate before the call is refused.
    ///
    /// # Panics
    ///
    /// When it is less than a millisecond.
    #[track_caller]
    pub fn gate_timeout(self, wait: Duration) -> Self {
        let id = &self.id;
        assert!(
            wait >= Duration::from_millis(1),
            "agent {id}: gate_timeout must be at least a millisecond"
        );
        self.set(|agent| agent.gate_timeout = Some(wait))
    }

    /// Everything the loop decides by. What a tool's function does is not:
    /// a port runs it, and the log holds what it answered.
    fn definition(&self) -> Value {
        json!({
            "loop": LOOP,
            "id": self.id,
            "source": self.source,
            "options": self.options,
            "tools": self.tools.iter().map(Tool::definition).collect::<Vec<_>>(),
            "needApproval": self.tools.iter().filter(|t| t.is_held()).map(|t| &t.definition().name).collect::<Vec<_>>(),
            "maxTurns": self.max_turns,
            "open": self.open,
            "attempts": self.attempts,
            "backoffMs": u64::try_from(self.backoff.as_millis()).unwrap_or(u64::MAX).to_string(),
            "gateTimeoutMs": self.gate_timeout.map(|t| t.as_millis().to_string()),
        })
    }
}

impl Director for Agent {
    fn director_ref(&self) -> &str {
        &self.id
    }

    fn hash(&self) -> &str {
        self.hash.get_or_init(|| {
            let hash = sha256(jcs(&self.definition()).as_bytes());
            format!("sha256-{}", hex::encode(&hash))
        })
    }

    fn tools(&self) -> &[Tool] {
        &self.tools
    }

    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut turn = Turning {
            agent: self,
            run: Draft::new(state, cause),
        };
        turn.unpark(state);
        turn.decide(cause);
        turn.dispatch();
        turn.run.finish()
    }
}
