//! The program a durable row gives: a function in a language of its own, so
//! a row can hold one. It is run by a workflow written with the public API,
//! as any author writes one.

use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use corbits_core::director::Gate;
use corbits_core::event::shapes::InferenceSourceRef;
use corbits_core::event::IsoTime;
use corbits_core::json::jcs;
use corbits_core::modules::{InputName, OpName};
use corbits_core::workflow::{first, try_at_most, Step, Waits};
use corbits_core::{DirectorName, Failure, Flow, SignalName, ToolName};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

type Vars = Map<String, Value>;
type Going<'a, T> = Pin<Box<dyn Future<Output = Result<T, Failure>> + Send + 'a>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Selector {
    From(String),
    Literal(Value),
    Object(BTreeMap<String, Selector>),
}

impl Selector {
    /// A path leads through objects alone.
    fn of(&self, vars: &Vars) -> Value {
        match self {
            Self::Literal(value) => value.clone(),
            Self::Object(fields) => {
                let fields = fields.iter();
                fields.map(|(key, of)| (key.clone(), of.of(vars))).collect()
            }
            Self::From(path) => {
                let mut keys = path.split('.');
                let first = keys.next().and_then(|key| vars.get(key));
                let found = keys.try_fold(first, |at, key| Some(at?.as_object()?.get(key)));
                found.flatten().cloned().unwrap_or_default()
            }
        }
    }
}

#[derive(Deserialize)]
struct Condition {
    equals: (Selector, Selector),
}

impl Condition {
    fn holds(&self, vars: &Vars) -> bool {
        jcs(&self.equals.0.of(vars)) == jcs(&self.equals.1.of(vars))
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Name {
    Said(String),
    Made(Selector),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Retry {
    attempts: Value,
    backoff_ms: Value,
    max_backoff_ms: Option<Value>,
    only: Option<Vec<String>>,
    unless: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Nothing {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum What {
    Call {
        tool: String,
        with: Selector,
    },
    Op {
        module: String,
        op: String,
        with: Selector,
    },
    Child {
        director: String,
        hash: Option<String>,
        with: Selector,
    },
    Prompt {
        source: InferenceSourceRef,
        instructions: String,
        about: Selector,
    },
    Gate {
        #[serde(rename = "type")]
        kind: String,
        request: Option<Selector>,
    },
    Signal {
        name: String,
        of: Option<String>,
    },
    Message(Nothing),
    Input {
        kind: String,
    },
    Sleep {
        ms: Value,
    },
    Until {
        at: Selector,
    },
    Now(Nothing),
    #[serde(skip)]
    Undo(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Said {
    name: Option<Name>,
    retry: Option<Retry>,
    timeout_ms: Option<Value>,
    #[serde(default)]
    idempotent: bool,
    undo: Option<Value>,
    #[serde(flatten)]
    what: Option<What>,
}

#[derive(Deserialize)]
#[serde(try_from = "Said")]
struct Ask {
    name: Option<Name>,
    retry: Option<Retry>,
    timeout_ms: Option<Value>,
    idempotent: bool,
    /// As the row has it: what no value of the API's types says is refused
    /// where it is asked for.
    undo: Option<Value>,
    what: What,
}

impl TryFrom<Said> for Ask {
    type Error = &'static str;

    fn try_from(said: Said) -> Result<Self, Self::Error> {
        let (what, undo) = match (said.what, said.undo) {
            (Some(what), undo) => (what, undo),
            (None, undo) => {
                let step = undo.as_ref().and_then(|undo| undo["step"].as_str());
                (
                    What::Undo(step.ok_or("a step asks for one thing")?.into()),
                    None,
                )
            }
        };
        Ok(Self {
            name: said.name,
            retry: said.retry,
            timeout_ms: said.timeout_ms,
            idempotent: said.idempotent,
            undo,
            what,
        })
    }
}

type Block = Vec<Statement>;

#[derive(Deserialize)]
struct Racer {
    name: String,
    r#do: Block,
}

#[derive(Deserialize)]
struct Fails {
    code: String,
    message: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Statement {
    Await {
        r#await: Box<Ask>,
        r#as: Option<String>,
    },
    Try {
        r#try: Block,
        catch: Option<Block>,
        finally: Option<Block>,
        r#as: Option<String>,
    },
    All {
        all: Vec<Block>,
        most: Option<usize>,
        r#as: Option<String>,
    },
    Each {
        each: Selector,
        item: String,
        r#do: Block,
        most: Option<usize>,
        r#as: Option<String>,
    },
    Race {
        race: Vec<Racer>,
        r#as: Option<String>,
    },
    Repeat {
        repeat: Block,
        until: Condition,
    },
    If {
        r#if: Condition,
        then: Option<Block>,
        r#else: Option<Block>,
    },
    Set {
        set: String,
        to: Selector,
    },
    Return {
        r#return: Selector,
    },
    Fail {
        fail: Fails,
    },
}

/// A name for as long as the process lives, as the names an author writes
/// are. A row's are few.
fn kept(name: &str) -> &'static str {
    static NAMES: LazyLock<Mutex<HashSet<&'static str>>> = LazyLock::new(Mutex::default);
    let mut names = NAMES.lock().expect("nothing panics as it holds this");
    if let Some(name) = names.get(name) {
        return name;
    }
    let name: &'static str = Box::leak(name.into());
    names.insert(name);
    name
}

/// A step a function cannot even write, since no value of the API's types
/// says it.
fn unsaid(why: impl Into<String>) -> Failure {
    Failure::new("threw", why)
}

/// A wait as an author writes one. What is no duration has no value of the
/// type, but one of half a millisecond has, and is the API's to refuse.
fn wait(ms: &Value) -> Result<Duration, Failure> {
    let duration = match ms.as_u64() {
        Some(ms) => Some(Duration::from_millis(ms)),
        None => (ms.as_f64()).and_then(|ms| Duration::try_from_secs_f64(ms / 1000.0).ok()),
    };
    duration.ok_or_else(|| unsaid(format!("{ms} is no duration")))
}

/// What a step may ask for, `undo` aside.
const KINDS: [&str; 11] = [
    "call", "op", "child", "prompt", "gate", "signal", "message", "input", "sleep", "until", "now",
];

/// The undo of a step, and the argument it is given that step's output as.
/// `Step::undo` takes one thing that acts and has no undo of its own, and an
/// argument has a name.
fn undo_of(undo: &Value) -> Result<(Ask, Option<String>), Failure> {
    let fields = undo
        .as_object()
        .ok_or_else(|| unsaid("an undo is a step"))?;
    let asked = KINDS.iter().filter(|kind| fields.contains_key(**kind));
    if asked.count() != 1 || fields.contains_key("undo") || fields.contains_key("n") {
        return Err(unsaid("an undo is one call, op or child"));
    }
    let given_as = match fields.get("outputAs") {
        None => None,
        Some(Value::String(argument)) => Some(argument.clone()),
        Some(_) => return Err(unsaid("an argument has a name")),
    };
    let undo = Ask::deserialize(undo).map_err(|why| unsaid(why.to_string()))?;
    Ok((undo, given_as))
}

impl Retry {
    /// The step with what a row says of its retries.
    fn said<O, K>(&self, step: Step<O, K>) -> Result<Step<O, K>, Failure> {
        let attempts = self.attempts.as_u64().and_then(|n| u32::try_from(n).ok());
        let attempts = attempts.ok_or_else(|| unsaid("no number of attempts"))?;
        let mut step = step.retry(attempts, wait(&self.backoff_ms)?);
        if let Some(longest) = &self.max_backoff_ms {
            step = step.longest(wait(longest)?);
        }
        if let Some(only) = &self.only {
            step = step.only(only.iter().map(String::as_str));
        }
        if let Some(unless) = &self.unless {
            step = step.unless(unless.iter().map(String::as_str));
        }
        Ok(step)
    }
}

/// The step with an undo as a row writes it.
fn with_undo<O: Serialize, K>(
    step: Step<O, K>,
    undo: &Value,
    flow: &Flow,
    vars: &Vars,
) -> Result<Step<O, K>, Failure> {
    let (undo, given_as) = undo_of(undo)?;
    let mut with = (undo.with(vars)).ok_or_else(|| unsaid("an undo does something"))?;
    if let Some(argument) = &given_as {
        let held = with.as_object().map(|with| with.contains_key(argument));
        if held != Some(false) || argument.is_empty() {
            return Err(unsaid(format!("the undo has no place for {argument:?}")));
        }
    }
    // What can fail does so here: the closure of an undo only answers one.
    drop(undo.acting(flow, vars, &with)?);
    Ok(step.undo(|gave| {
        if let Some(argument) = given_as {
            with[argument] = serde_json::to_value(gave).expect("it is handed to an undo");
        }
        let taken_back = undo.acting(flow, vars, &with).expect("it was asked for");
        match &undo.retry {
            // The one thing an SDK does by itself, which the log always says.
            None => taken_back.retry(10, Duration::from_secs(1)),
            Some(_) => taken_back,
        }
    }))
}

impl Ask {
    /// The step as it is given, and nothing an SDK does by itself.
    fn said<O: Serialize, K>(
        &self,
        flow: &Flow,
        vars: &Vars,
        step: Step<O, K>,
    ) -> Result<Step<O, K>, Failure> {
        let mut step = step.once();
        if let Some(retry) = &self.retry {
            step = retry.said(step)?;
        }
        if let Some(ms) = &self.timeout_ms {
            step = step.timeout(wait(ms)?);
        }
        if self.idempotent {
            step = step.idempotent();
        }
        step = match &self.name {
            None => step,
            Some(Name::Said(name)) => step.named(name),
            Some(Name::Made(name)) => match name.of(vars) {
                Value::String(name) => step.named(name),
                name => step.named(name.to_string()),
            },
        };
        match &self.undo {
            None => Ok(step),
            Some(undo) => with_undo(step, undo, flow, vars),
        }
    }

    /// What it hands on, of a step that does something.
    fn with(&self, vars: &Vars) -> Option<Value> {
        match &self.what {
            What::Call { with, .. } | What::Op { with, .. } | What::Child { with, .. } => {
                Some(with.of(vars))
            }
            _ => None,
        }
    }

    /// The step, when it is one that does something.
    fn acts(&self, flow: &Flow, vars: &Vars) -> Result<Option<Step<Value>>, Failure> {
        let with = self.with(vars);
        with.map(|with| self.acting(flow, vars, &with)).transpose()
    }

    /// One that does something, with this.
    fn acting(&self, flow: &Flow, vars: &Vars, with: &Value) -> Result<Step<Value>, Failure> {
        let step = match &self.what {
            What::Call { tool, .. } => {
                if !with.is_object() {
                    return Err(unsaid("a call takes an object"));
                }
                flow.call_tool(ToolName::new(kept(tool)), with)
            }
            What::Op { module, op, .. } => flow.call_op(OpName::new(kept(module), kept(op)), with),
            What::Child { director, hash, .. } => {
                let step = flow.child(DirectorName::new(kept(director)), with);
                match hash {
                    Some(hash) => step.pinned_to(hash),
                    None => step,
                }
            }
            _ => return Err(unsaid("it does nothing")),
        };
        self.said(flow, vars, step)
    }

    /// The step, when it is one that waits, and what it gives as JSON.
    fn waits<'a>(&self, flow: &Flow, vars: &Vars) -> Result<Going<'a, Value>, Failure> {
        match &self.what {
            What::Prompt {
                source,
                instructions,
                about,
            } => {
                let about = about.of(vars);
                let about = about
                    .as_str()
                    .ok_or_else(|| unsaid("a model is told a text"))?;
                let step = flow.prompt(instructions, about);
                self.json(flow, vars, step.from_source(source.clone()))
            }
            What::Gate { kind, request } => {
                let gate = match kind.as_str() {
                    "approval" => Gate::approval("gate"),
                    _ => Gate::answer("gate"),
                };
                let gate = match request {
                    Some(request) => gate.request(request.of(vars)),
                    None => gate,
                };
                self.json(flow, vars, flow.ask(gate))
            }
            What::Signal { name, of } => {
                let name = SignalName::<Value>::new(kept(name));
                let step = match of {
                    Some(of) => flow.signal_of(name, of),
                    None => flow.signal(name),
                };
                self.json(flow, vars, step)
            }
            What::Input { kind } => {
                let name = kind
                    .strip_prefix("input.")
                    .and_then(|of| of.split_once(':'));
                let (module, name) = name.ok_or_else(|| unsaid("no module's input"))?;
                let input = InputName::<Value>::new(kept(module), kept(name));
                self.json(flow, vars, flow.receive(input))
            }
            What::Sleep { ms } => {
                let step = flow.sleep(wait(ms)?).step();
                self.json(flow, vars, step)
            }
            What::Until { at } => {
                let at = at.of(vars);
                let at = IsoTime::new(at.as_str().unwrap_or_default());
                let at = at.map_err(|why| unsaid(why.to_string()))?;
                self.json(flow, vars, flow.sleep_until(at).step())
            }
            What::Now(_) => self.json(flow, vars, flow.now().step()),
            What::Undo(step) => self.json(flow, vars, flow.undo_named(step)),
            _ => self.json(flow, vars, flow.message().read::<Value>()),
        }
    }

    fn json<'a, O>(
        &self,
        flow: &Flow,
        vars: &Vars,
        step: Step<O, Waits>,
    ) -> Result<Going<'a, Value>, Failure>
    where
        O: Serialize + DeserializeOwned + Send + 'a,
    {
        let step = self.said(flow, vars, step)?;
        Ok(Box::pin(async move { Ok(json!(step.await?)) }))
    }

    async fn go(&self, flow: &Flow, vars: &Vars) -> Result<Value, Failure> {
        match self.acts(flow, vars)? {
            Some(step) => step.await,
            None => self.waits(flow, vars)?.await,
        }
    }
}

impl Statement {
    /// What its block gives, when it came to a `return`.
    fn go<'a>(&'a self, flow: &'a Flow, vars: &'a mut Vars) -> Going<'a, Option<Value>> {
        Box::pin(async move {
            let (value, name) = match self {
                Self::Await { r#await, r#as } => (r#await.go(flow, vars).await?, r#as),
                Self::Try {
                    r#try,
                    catch,
                    finally,
                    r#as,
                } => {
                    let mut gave = run(r#try, flow, vars).await;
                    if let (Err(why), Some(catch)) = (&gave, catch) {
                        if let Some(name) = r#as {
                            vars.insert(name.clone(), caught(why));
                        }
                        gave = run(catch, flow, vars).await;
                    }
                    if let Some(finally) = finally {
                        run(finally, flow, vars).await?;
                    }
                    return gave;
                }
                Self::All { all, most, r#as } => {
                    let branches = all.iter().map(|one| branch(one, flow, vars.clone()));
                    let most = most.unwrap_or(usize::MAX);
                    (try_at_most(most, branches).await?.into(), r#as)
                }
                Self::Each {
                    each,
                    item,
                    r#do,
                    most,
                    r#as,
                } => {
                    let items = each.of(vars);
                    let items = items.as_array().cloned().unwrap_or_default();
                    let branches = items.into_iter().map(|one| {
                        let mut vars = vars.clone();
                        vars.insert(item.clone(), one);
                        branch(r#do, flow, vars)
                    });
                    let most = most.unwrap_or(usize::MAX);
                    (try_at_most(most, branches).await?.into(), r#as)
                }
                Self::Race { race, r#as } => {
                    let racers = race.iter().map(|one| branch(&one.r#do, flow, vars.clone()));
                    let (winner, value) = first(racers).await;
                    let won = [
                        ("winner", race[winner].name.clone().into()),
                        ("value", value?),
                    ];
                    let won = won.map(|(key, value)| (key.into(), value));
                    (Value::Object(won.into_iter().collect()), r#as)
                }
                Self::Repeat { repeat, until } => loop {
                    let gave = run(repeat, flow, vars).await?;
                    if gave.is_some() || until.holds(vars) {
                        return Ok(gave);
                    }
                },
                Self::If { r#if, then, r#else } => {
                    let taken = if r#if.holds(vars) { then } else { r#else };
                    return match taken {
                        Some(taken) => run(taken, flow, vars).await,
                        None => Ok(None),
                    };
                }
                Self::Set { set, to } => {
                    let value = to.of(vars);
                    vars.insert(set.clone(), value);
                    return Ok(None);
                }
                Self::Return { r#return } => return Ok(Some(r#return.of(vars))),
                Self::Fail { fail } => return Err(Failure::new(&fail.code, &fail.message)),
            };
            if let Some(name) = name {
                vars.insert(name.clone(), value);
            }
            Ok(None)
        })
    }
}

/// What a `catch` is given of a failure.
fn caught(why: &Failure) -> Value {
    let code = why.code().unwrap_or("threw");
    json!({ "code": code, "message": why.message })
}

async fn run(block: &Block, flow: &Flow, vars: &mut Vars) -> Result<Option<Value>, Failure> {
    for one in block {
        let gave = one.go(flow, vars).await?;
        if gave.is_some() {
            return Ok(gave);
        }
    }
    Ok(None)
}

/// A branch has the variables as they stood, and its own from there on.
fn branch<'a>(block: &'a Block, flow: &'a Flow, mut vars: Vars) -> Going<'a, Value> {
    Box::pin(async move { Ok(run(block, flow, &mut vars).await?.unwrap_or_default()) })
}

#[derive(Clone)]
pub struct Program(Arc<Block>);

impl Program {
    pub fn read(given: &Value) -> Result<Self, String> {
        let block = Block::deserialize(given).map_err(|why| why.to_string())?;
        Ok(Self(Arc::new(block)))
    }

    pub async fn run(self, flow: Flow, input: Value) -> Result<Value, Failure> {
        let vars = [("input".to_string(), input)].into_iter().collect();
        branch(&self.0, &flow, vars).await
    }
}
