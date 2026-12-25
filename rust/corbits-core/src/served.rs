//! What an executor is given, however it is made: its directors, and what
//! serves the ports their runs ask.

use std::collections::{BTreeMap, HashMap};
use std::error::Error;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use async_trait::async_trait;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::director::{Director, Directors, InvalidDirectors, Resolver};
use crate::event::port::{AccessDecision, AccessOutput, AccessRequest};
use crate::event::shapes::GrantRef;
use crate::event::Failure;
use crate::executor::ExecutorOptions;
use crate::in_words::debug_in_words;
use crate::modules::OpName;
use crate::ports::driven::{Access, DrivenPorts, ModuleAdapter, PortContext, Tools};
use crate::ports::PortError;
use crate::sealed::Seal;
use crate::time::{system_clock, Clock};
use crate::tool::{failure, within_grace, Carried};
use crate::values::{read, written};

/// A policy that allows everything: a runtime in one process and a worker
/// ask nobody unless they are given another.
struct AllowAll;

#[async_trait]
impl Access for AllowAll {
    async fn decide(&self, _: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        // Named in the log, so a reader can tell that nobody was asked.
        let grant = GrantRef {
            grant_id: "allow-all".into(),
        };
        Ok(AccessOutput {
            matched: Some(vec![grant]),
            ..AccessOutput::new(AccessDecision::Allow)
        })
    }
}

/// Why an executor, a runtime or a worker cannot be made as it was asked.
/// Each is met when it is built, not when a run first needs what is missing.
#[derive(Clone, thiserror::Error)]
#[non_exhaustive]
pub enum BuildError {
    /// The directors cannot be held together.
    #[error(transparent)]
    Directors(#[from] InvalidDirectors),
    /// It would decide no run.
    #[error("no director was given")]
    NoDirector,
    /// A director calls an op of a module that nothing serves.
    #[error("director {director} may call {op}, and nothing given serves it")]
    Unserved {
        /// The director's ref.
        director: String,
        /// The op, `module:op`.
        op: String,
    },
    /// Two clocks: a lease would run out, or a timer be due, by one of them
    /// and not by the other.
    #[error("the stores go by another clock than `.clock(..)` gave: make them by `Stores::in_memory_at(&clock)`")]
    Clocks,
    /// It would work on no run.
    #[error("concurrency(0) would run nothing")]
    NoConcurrency,
    /// What it was to be called is no name.
    #[error("the name given is none: {0}")]
    Name(String),
    /// A director asks a model, as every [`Agent`](crate::Agent) does, and
    /// none was given.
    #[error("director {director} asks a model, and none was given: give the builder one by `.inference(..)`")]
    NoModel {
        /// The director's ref.
        director: String,
    },
}

debug_in_words!(BuildError);

type Answering = Pin<Box<dyn Future<Output = Result<Value, Failure>> + Send>>;
type Op = Arc<dyn Fn(Value, PortContext) -> Answering + Send + Sync>;

/// A function that can serve a module's op: `async fn(Input) -> Result<Output, E>`,
/// or one that takes a [`PortContext`] besides, whose `key` is the one to make
/// the effect once under. `Marker` tells the two apart. Sealed: every such
/// function is one already.
#[diagnostic::on_unimplemented(
    message = "`{Self}` cannot serve this op",
    label = "must be `async fn(Input) -> Result<Output, E>` of the op's types, or take a `PortContext` second"
)]
pub trait OpFn<I, O, Marker>: Send + Sync + 'static {
    #[doc(hidden)]
    fn run(&self, input: I, context: PortContext, _: Seal) -> Answering;
}

fn answering<O: Serialize, E: Into<Box<dyn Error + Send + Sync>>>(
    run: impl Future<Output = Result<O, E>> + Send + 'static,
) -> Answering {
    Box::pin(async move {
        let output = run.await.map_err(failure)?;
        written("the op's answer", &output).map_err(failure)
    })
}

impl<F, Fut, I, O, E> OpFn<I, O, (E,)> for F
where
    F: Fn(I) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<O, E>> + Send + 'static,
    O: Serialize,
    E: Into<Box<dyn Error + Send + Sync>>,
{
    fn run(&self, input: I, _: PortContext, _: Seal) -> Answering {
        answering(self(input))
    }
}

impl<F, Fut, I, O, E> OpFn<I, O, (E, PortContext)> for F
where
    F: Fn(I, PortContext) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<O, E>> + Send + 'static,
    O: Serialize,
    E: Into<Box<dyn Error + Send + Sync>>,
{
    fn run(&self, input: I, context: PortContext, _: Seal) -> Answering {
        answering(self(input, context))
    }
}

/// The ops of one module, each served by a function of its own.
#[derive(Clone, Default)]
struct Ops(BTreeMap<&'static str, Op>);

#[async_trait]
impl ModuleAdapter for Ops {
    fn serves(&self, op: &str) -> bool {
        self.0.contains_key(op)
    }

    async fn call(&self, op: &str, input: Value, context: PortContext) -> Result<Value, Failure> {
        let run = self.0.get(op);
        let run = run.ok_or_else(|| PortError::new(format!("no op {op}")))?;
        let signal = context.signal.clone();
        within_grace(&signal, run(input, context)).await
    }
}

/// What serves each module's ops, by the module's name, and whether a model
/// is there to ask.
#[derive(Clone, Default)]
pub(crate) struct Modules {
    adapters: HashMap<String, Arc<dyn ModuleAdapter>>,
    model: bool,
}

impl Modules {
    /// Whether something serves every op that `director` itself may call, and
    /// the model it asks.
    pub fn check(&self, director: &dyn Director) -> Result<(), BuildError> {
        if director.asks_model() && !self.model {
            let director = director.director_ref().into();
            return Err(BuildError::NoModel { director });
        }
        for module in director.modules() {
            let spec = module.spec();
            let adapter = self.adapters.get(spec.name());
            let unserved = |op: &&String| !adapter.is_some_and(|adapter| adapter.serves(op));
            if let Some(op) = spec.ops().keys().find(unserved) {
                return Err(BuildError::Unserved {
                    director: director.director_ref().into(),
                    op: format!("{}:{op}", spec.name()),
                });
            }
        }
        Ok(())
    }
}

/// What a builder was given so far.
#[derive(Default)]
pub(crate) struct Served {
    pub current: Vec<Arc<dyn Director>>,
    pub previous: Vec<Arc<dyn Director>>,
    pub ports: DrivenPorts,
    pub tools: Option<Arc<dyn Tools>>,
    adapters: HashMap<String, Arc<dyn ModuleAdapter>>,
    ops: HashMap<&'static str, Ops>,
    pub clock: Option<Clock>,
}

impl Served {
    /// Nothing yet, but for a policy that allows everything.
    pub fn allowing_all() -> Self {
        Self {
            ports: DrivenPorts::default().access(AllowAll),
            ..Self::default()
        }
    }

    pub fn op<I: DeserializeOwned + 'static, O: 'static, Marker>(
        &mut self,
        op: OpName<I, O>,
        run: impl OpFn<I, O, Marker>,
    ) {
        let serve: Op = Arc::new(move |input, context| match read("the op's input", &input) {
            Ok(input) => run.run(input, context, Seal),
            Err(why) => Box::pin(async move { Err(failure(why)) }),
        });
        let of = self.ops.entry(op.module()).or_default();
        of.0.insert(op.as_str(), serve);
    }

    pub fn module(&mut self, name: String, adapter: Arc<dyn ModuleAdapter>) {
        self.adapters.insert(name, adapter);
    }

    /// What serves the modules: the adapter given for one, else its ops.
    pub fn modules(&self) -> Modules {
        let ops = self.ops.iter().map(|(name, ops)| {
            let ops: Arc<dyn ModuleAdapter> = Arc::new(ops.clone());
            ((*name).to_string(), ops)
        });
        let mut adapters: HashMap<_, _> = ops.collect();
        adapters.extend(self.adapters.clone());
        let model = self.ports.get("inference").is_some();
        Modules { adapters, model }
    }

    /// The directors, once every op that one of them or of those they may
    /// spawn calls has something to serve it.
    pub fn directors(&self) -> Result<Directors, BuildError> {
        let directors = Directors::new(self.current.clone())?;
        let directors = directors.with_previous(self.previous.clone())?;
        let modules = self.modules();
        for director in directors.current().chain(directors.previous()) {
            modules.check(director.as_ref())?;
        }
        Ok(directors)
    }

    /// What tells the time: the clock given, which is that of the stores if
    /// they have one, or theirs.
    pub fn clock(&self, stores: Option<&Clock>) -> Result<Clock, BuildError> {
        match (&self.clock, stores) {
            (Some(given), Some(theirs)) if !Arc::ptr_eq(given, theirs) => Err(BuildError::Clocks),
            (Some(clock), _) | (None, Some(clock)) => Ok(clock.clone()),
            (None, None) => Ok(system_clock()),
        }
    }

    /// Hands it all to an executor that decides with `directors`.
    pub fn give(self, options: &mut ExecutorOptions, directors: Arc<dyn Resolver>, clock: Clock) {
        options.modules = self.modules().adapters;
        options.only_carried = self.tools.is_none();
        options.driven = self.ports.tools(Carried { rest: self.tools });
        options.directors = directors;
        options.clock = clock;
    }
}

/// The methods every builder has, over its `served`.
macro_rules! serves {
    ($builder:ident) => {
        impl $builder {
            /// Decides runs with `director`, and with those it may spawn.
            pub fn director(mut self, director: impl $crate::Director + 'static) -> Self {
                self.served.current.push(std::sync::Arc::new(director));
                self
            }

            /// Keeps an earlier version of a director, for the runs under it.
            /// It is given no new run.
            pub fn previous(mut self, director: impl $crate::Director + 'static) -> Self {
                self.served.previous.push(std::sync::Arc::new(director));
                self
            }

            /// The model agents ask.
            pub fn inference(
                mut self,
                inference: impl $crate::ports::driven::Inference + 'static,
            ) -> Self {
                self.served.ports = self.served.ports.inference(inference);
                self
            }

            /// Tools beside those the directors carry, which win by name.
            pub fn tools(mut self, tools: impl $crate::ports::driven::Tools + 'static) -> Self {
                self.served.tools = Some(std::sync::Arc::new(tools));
                self
            }

            /// Who may do what.
            pub fn access(mut self, access: impl $crate::ports::driven::Access + 'static) -> Self {
                self.served.ports = self.served.ports.access(access);
                self
            }

            /// What sends messages.
            pub fn messaging(
                mut self,
                messaging: impl $crate::ports::driven::Messaging + 'static,
            ) -> Self {
                self.served.ports = self.served.ports.messaging(messaging);
                self
            }

            /// What names and seals credentials, which never enter a log.
            pub fn secrets(
                mut self,
                secrets: impl $crate::ports::driven::Secrets + 'static,
            ) -> Self {
                self.served.ports = self.served.ports.secrets(secrets);
                self
            }

            /// What runs sidecars: sandboxes that hold credentials and run
            /// tools.
            pub fn isolation(
                mut self,
                isolation: impl $crate::ports::driven::Isolation + 'static,
            ) -> Self {
                self.served.ports = self.served.ports.isolation(isolation);
                self
            }

            /// Serves an op of a module with an async function of its types.
            pub fn op<I, O, Marker>(
                mut self,
                op: $crate::modules::OpName<I, O>,
                run: impl $crate::served::OpFn<I, O, Marker>,
            ) -> Self
            where
                I: serde::de::DeserializeOwned + 'static,
                O: 'static,
            {
                self.served.op(op, run);
                self
            }

            /// Serves every op of a module with an adapter of your own, which
            /// replaces every [`op`](Self::op) given for that module.
            pub fn module(
                mut self,
                name: impl Into<String>,
                adapter: impl $crate::ports::driven::ModuleAdapter + 'static,
            ) -> Self {
                let adapter = std::sync::Arc::new(adapter);
                self.served.module(name.into(), adapter);
                self
            }

            /// What tells the time: the clock of its stores unless given, and
            /// the system's when they have none. Stores in memory are made
            /// with the same one, or it cannot be built.
            pub fn clock(mut self, clock: $crate::time::Clock) -> Self {
                self.served.clock = Some(clock);
                self
            }
        }
    };
}
pub(crate) use serves;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::director::{Cause, Command, DirectorError};
    use crate::event::port::ToolsListOutput;
    use crate::event::{parse_event, Id, Name};
    use crate::modules::{tests::notes, Module, Shape};
    use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
    use crate::state::{fold, RunState};
    use crate::Tool;

    #[derive(Default)]
    struct Held {
        reference: &'static str,
        hash: &'static str,
        directors: Vec<Arc<dyn Director>>,
        modules: Vec<Arc<dyn Module>>,
        tools: Vec<Tool>,
    }

    impl Director for Held {
        fn director_ref(&self) -> &str {
            self.reference
        }

        fn hash(&self) -> &str {
            self.hash
        }

        fn directors(&self) -> &[Arc<dyn Director>] {
            &self.directors
        }

        fn modules(&self) -> &[Arc<dyn Module>] {
            &self.modules
        }

        fn tools(&self) -> &[Tool] {
            &self.tools
        }

        fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
            Ok(Vec::new())
        }
    }

    /// A director that calls no op, over a child that may call one.
    fn parent() -> Arc<dyn Director> {
        let child = Held {
            reference: "child",
            hash: "1",
            modules: vec![Arc::new(notes())],
            ..Held::default()
        };
        Arc::new(Held {
            reference: "parent",
            hash: "1",
            directors: vec![Arc::new(child)],
            ..Held::default()
        })
    }

    async fn saved(_: Value) -> Result<Value, Failure> {
        Ok(json!({ "text": "saved" }))
    }

    const SAVE: OpName<Value, Value> = OpName::new("notes", "save");

    #[test]
    fn an_op_that_nothing_serves_is_met_in_a_child_and_a_kept_version() {
        let unserved = "director child may call notes:save, and nothing given serves it";
        let mut served = Served::default();
        served.current.push(parent());
        assert_eq!(served.directors().unwrap_err().to_string(), unserved);
        served.previous = std::mem::take(&mut served.current);
        assert_eq!(served.directors().unwrap_err().to_string(), unserved);
        served.op(SAVE, saved);
        assert!(served.directors().is_ok());
    }

    #[test]
    fn an_error_out_of_main_is_in_words() {
        let director = "forecaster".into();
        let why = BuildError::NoModel { director };
        let why: Box<dyn Error> = crate::RuntimeError::from(why).into();
        let said = "director forecaster asks a model, and none was given: give the builder one by `.inference(..)`";
        assert_eq!(format!("{why:?}"), said);
    }

    #[test]
    fn an_adapter_replaces_the_ops_given_for_its_module() {
        let mut served = Served::default();
        served.current.push(parent());
        served.op(SAVE, saved);
        served.module("notes".into(), Arc::new(Ops::default()));
        assert!(served.directors().is_err());
    }

    #[tokio::test]
    async fn a_run_under_a_kept_version_is_offered_that_ones_tools() {
        let tool = |name: &str| {
            Tool::with_shape(name, "", Shape::object(), |_| async {
                Ok::<_, Failure>(())
            })
        };
        let version = |hash, tools| -> Arc<dyn Director> {
            Arc::new(Held {
                reference: "a",
                hash,
                tools,
                ..Held::default()
            })
        };
        let mut served = Served::default();
        served
            .current
            .push(version("2", vec![tool("both"), tool("new")]));
        served
            .previous
            .push(version("1", vec![tool("both"), tool("old")]));
        let mut options = ExecutorOptions::new(
            Name::new("e").unwrap(),
            Arc::new(MemoryLogStore::default()),
            Arc::new(MemoryLease::default()),
            Arc::new(MemoryInbox::default()),
        );
        let directors = served.directors().unwrap();
        served.give(&mut options, Arc::new(directors), system_clock());

        let started = json!({
            "v": 1, "runId": "run-1", "seq": 1, "id": "e1", "at": "2026-01-01T00:00:00.000Z",
            "actor": { "executorId": "n", "lease": 1 }, "kind": "run.started",
            "data": { "directorRef": "a", "trigger": { "type": "manual", "payload": null } },
        });
        let state = fold(&[parse_event(started).unwrap()], None);
        let mut context = PortContext::of(&state, Id::new("i").unwrap()).unwrap();
        // The executor hands a call those of the version that decides.
        let decides = options.directors.resolve("a", Some("1")).unwrap();
        context.carried = decides.tools().to_vec();
        let tools = options.driven.get("tools").unwrap();
        let listed = tools.call(crate::event::Op::ToolsList, json!({}), context);
        let listed: ToolsListOutput = serde_json::from_value(listed.await.unwrap()).unwrap();
        let names: Vec<_> = listed.tools.iter().map(|tool| &tool.name).collect();
        assert_eq!(names, ["both", "old"]);
    }
}
