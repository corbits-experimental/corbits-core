//! What a document's names mean to a program.

use std::fmt;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::function::{Function, FunctionLibrary, PureFn};
use super::{hint, shapes, InvalidDocument, LoadedDocument, NamesPure, Need, NeedKind, Problem};
use super::{Address, Step, StepKind, WorkflowDocument};
use crate::director::Director;
use crate::event::shapes::ToolDefinition;
use crate::hex;
use crate::json::jcs;
use crate::modules::Module;
use crate::sealed::Seal;
use crate::sha256::sha256;
use crate::shaped::Shaped;
use crate::tool::Tool;

/// A director a step may run.
#[derive(Clone)]
pub(super) enum Child {
    Held(Arc<dyn Director>),
    /// Whoever serves its ref runs it, under this version when given.
    Elsewhere(Option<String>),
}

impl Child {
    pub(super) fn hash(&self) -> Option<&str> {
        match self {
            Child::Held(director) => Some(director.hash()),
            Child::Elsewhere(hash) => hash.as_deref(),
        }
    }
}

#[derive(Clone)]
struct HeldTool {
    definition: ToolDefinition,
    /// `None` when another executor runs it.
    tool: Option<Tool>,
}

/// What the names in a document mean to this program: the tools, directors,
/// modules and functions its steps may call. Of two of one name, the one
/// given last is meant.
///
/// ```
/// # use corbits_core::{tool, document::Registry, Failure, WorkflowDocument};
/// /// Greets someone.
/// #[tool]
/// async fn greet(name: String) -> Result<String, Failure> { Ok(format!("Hello, {name}")) }
///
/// let registry = Registry::new()
///     .tool(greet::tool())
///     .function("shout", "1", |text: String| text.to_uppercase());
///
/// let document: WorkflowDocument = r#"{
///     "id": "hello",
///     "steps": {
///         "greet": { "tool": "greet" },
///         "shout": { "after": ["greet"], "compute": "shout" }
///     }
/// }"#.parse()?;
/// assert!(registry.missing(&document).is_empty());
/// let hello = registry.load(&document)?;
/// # Ok::<(), corbits_core::document::InvalidDocument>(())
/// ```
#[derive(Clone, Default)]
pub struct Registry {
    directors: Vec<(String, Child)>,
    tools: Vec<HeldTool>,
    modules: Vec<Arc<dyn Module>>,
    functions: Vec<Function>,
}

impl fmt::Debug for Registry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut shown = f.debug_struct("Registry");
        for (kind, plural) in [
            (NeedKind::Director, "directors"),
            (NeedKind::Tool, "tools"),
            (NeedKind::Op, "ops"),
            (NeedKind::Input, "inputs"),
            (NeedKind::Function, "functions"),
        ] {
            shown.field(plural, &self.names(kind));
        }
        shown.finish()
    }
}

impl Registry {
    /// An empty one: it holds nothing a document may name.
    pub fn new() -> Self {
        Self::default()
    }

    /// Holds an agent, a workflow or another director, which a `run` and a
    /// `loop` name by its ref.
    #[must_use]
    pub fn director(mut self, director: impl Director + 'static) -> Self {
        let name = director.director_ref().to_owned();
        self.directors.push((name, Child::Held(Arc::new(director))));
        self
    }

    /// Knows a director by its ref alone, which another worker serves: its
    /// current version, or the one of this `hash`. Wait for a run that starts
    /// one through [`Runs`](crate::Runs): the [`Run`](crate::Run) of a
    /// `LocalRuntime` fails as `Unresolved` at a child nobody here holds.
    #[must_use]
    pub fn director_elsewhere(mut self, reference: impl Into<String>, hash: Option<&str>) -> Self {
        let hash = hash.map(ToOwned::to_owned);
        self.directors
            .push((reference.into(), Child::Elsewhere(hash)));
        self
    }

    /// Holds a tool, which a `tool` step names.
    #[must_use]
    pub fn tool(self, tool: Tool) -> Self {
        self.tools([tool])
    }

    /// Holds these tools.
    #[must_use]
    pub fn tools(mut self, tools: impl IntoIterator<Item = Tool>) -> Self {
        self.tools.extend(tools.into_iter().map(|tool| HeldTool {
            definition: tool.definition().clone(),
            tool: Some(tool),
        }));
        self
    }

    /// Knows a tool that the runtime's own `tools` port serves.
    #[must_use]
    pub fn tool_elsewhere(mut self, definition: ToolDefinition) -> Self {
        let tool = None;
        self.tools.push(HeldTool { definition, tool });
        self
    }

    /// Holds a module, whose ops and inputs a `call` and a `receive` name as
    /// `<module>:<name>`.
    #[must_use]
    pub fn module(mut self, module: Arc<dyn Module>) -> Self {
        self.modules.push(module);
        self
    }

    /// Holds a pure function, which a `compute`, `while`, `carry` or `where`
    /// names: `fn(A) -> O`, or `fn(A) -> Result<O, E>`, whose `Err` fails
    /// the step with what it says. It runs inside a decision, and again when
    /// one is repeated: no clock, no random number, no I/O. By a
    /// [`FunctionName`](super::FunctionName) it must be the function the
    /// documents were written for, or it does not compile.
    ///
    /// The version is part of the hash of every document that names it, as
    /// a [`Workflow`](crate::Workflow)'s is of its own. Raise it with each
    /// change of what the function answers, one in a function it calls
    /// included: nothing notices for you, and a run under way then goes on
    /// with the new answers. What a function answered before is in the log
    /// and stays.
    #[must_use]
    pub fn function<Args, O: Serialize + Shaped, Marker>(
        mut self,
        name: impl NamesPure<Args, O>,
        version: &str,
        function: impl PureFn<Args, O, Marker>,
    ) -> Self {
        let held = Function::native(name.name(Seal), version, function);
        self.functions.push(held);
        self
    }

    /// Holds every function of a library, by its own names.
    #[must_use]
    pub fn library(mut self, library: impl FunctionLibrary + 'static) -> Self {
        let library: Arc<dyn FunctionLibrary> = Arc::new(library);
        let names = library.names().into_iter();
        self.functions
            .extend(names.map(|name| Function::of_library(&library, name)));
        self
    }

    /// The names it holds of a kind: what a document's author may choose
    /// from.
    pub fn names(&self, kind: NeedKind) -> Vec<String> {
        let parts = |inputs: bool| {
            let parts = self.modules.iter().flat_map(move |module| {
                let spec = module.spec();
                let names: Vec<&String> = if inputs {
                    spec.inputs().keys().collect()
                } else {
                    spec.ops().keys().collect()
                };
                let full = |name| format!("{}:{name}", spec.name());
                names.into_iter().map(full).collect::<Vec<_>>()
            });
            parts.collect::<Vec<_>>()
        };
        let mut names: Vec<String> = match kind {
            NeedKind::Director => self
                .directors
                .iter()
                .map(|(name, _)| name.clone())
                .collect(),
            NeedKind::Tool => {
                let tools = self.tools.iter();
                tools.map(|held| held.definition.name.clone()).collect()
            }
            NeedKind::Op => parts(false),
            NeedKind::Input => parts(true),
            NeedKind::Function => self.functions.iter().map(|one| one.name.clone()).collect(),
            _ => Vec::new(),
        };
        names.sort();
        names.dedup();
        names
    }

    /// What the document names and this registry does not hold: nothing, of
    /// one that [`load`](Self::load) would take.
    pub fn missing(&self, document: &WorkflowDocument) -> Vec<Need> {
        let needs = document.needs().into_iter();
        needs
            .filter(|need| !self.names(need.kind).contains(&need.name))
            .collect()
    }

    /// What to look at in a document that would load, each at its place:
    /// the document's own [`notes`](WorkflowDocument::notes), and where a
    /// step hands a tool, a function or an op what does not fit its types,
    /// or reads of a function's answer what is not in it. Such a run fails,
    /// unless the types say more than the code asks. A name that is missing
    /// is not looked into.
    pub fn notes(&self, document: &WorkflowDocument) -> Vec<Problem> {
        let mut notes = document.notes();
        let own = shapes::notes(document, &self.bound(document));
        notes.extend(document.located(own));
        notes
    }

    /// The document as a director that runs it.
    ///
    /// # Errors
    ///
    /// When it names what is not held here, with each such name (code
    /// `unheld`), or reads of a module's value what its shape has not
    /// (`shape`).
    pub fn load(&self, document: &WorkflowDocument) -> Result<LoadedDocument, InvalidDocument> {
        self.loaded(document, false)
    }

    /// Loads as the shared rows have it: a step may call a tool nobody
    /// holds. No part of the API.
    ///
    /// # Errors
    ///
    /// As [`load`](Self::load).
    #[doc(hidden)]
    pub fn __load_for_rows(
        &self,
        document: &WorkflowDocument,
    ) -> Result<LoadedDocument, InvalidDocument> {
        self.loaded(document, true)
    }

    fn loaded(
        &self,
        document: &WorkflowDocument,
        any_tool: bool,
    ) -> Result<LoadedDocument, InvalidDocument> {
        let refused = |problems| Err(document.refused(problems));
        for (i, module) in self.modules.iter().enumerate() {
            let name = module.spec().name();
            let mut before = self.modules[..i].iter();
            if before.any(|other| other.spec().name() == name) {
                let why = format!("two of the modules held for it are named {name}");
                return refused(vec![Problem::new("modules", "", why)]);
            }
        }
        let unheld = self.unheld(document, any_tool);
        if !unheld.is_empty() {
            return refused(unheld);
        }
        let bound = self.bound(document);
        let problems = shapes::check(document.flow(), &bound);
        if !problems.is_empty() {
            return refused(problems);
        }
        Ok(LoadedDocument::new(document.clone(), bound))
    }

    fn unheld(&self, document: &WorkflowDocument, any_tool: bool) -> Vec<Problem> {
        let mut problems = Vec::new();
        for named in document.names() {
            let any = named.kind == NeedKind::Tool && named.step.is_some() && any_tool;
            let held = self.names(named.kind);
            if any || held.iter().any(|one| one == named.name) {
                continue;
            }
            let of = named.step.map(|step| format!("step {step}: "));
            let hint = hint(named.name, held.iter().map(String::as_str));
            let held = if held.is_empty() {
                "none".into()
            } else {
                held.join(", ")
            };
            let why = format!(
                "{}names the {} {}, which is not known here; known: {held}{hint}",
                of.unwrap_or_default(),
                named.kind,
                named.name,
            );
            problems.push(Problem::new("unheld", named.at, why));
        }
        problems
    }

    fn bound(&self, document: &WorkflowDocument) -> Bound {
        let needs = document.needs();
        let needed = |kind: NeedKind, name: &str| {
            let mut needs = needs.iter();
            needs.any(|need| need.kind == kind && need.name == name)
        };
        let used = |module: &&Arc<dyn Module>| {
            let prefix = format!("{}:", module.spec().name());
            let part = |need: &Need| matches!(need.kind, NeedKind::Op | NeedKind::Input);
            let mut needs = needs.iter();
            needs.any(|need| part(need) && need.name.starts_with(&prefix))
        };
        Bound {
            directors: last(
                &self.directors,
                |(name, _)| name,
                |name| needed(NeedKind::Director, name),
            ),
            tools: last(
                &self.tools,
                |held| &held.definition.name,
                |name| needed(NeedKind::Tool, name),
            ),
            modules: self.modules.iter().filter(used).cloned().collect(),
            functions: last(
                &self.functions,
                |one| &one.name,
                |name| needed(NeedKind::Function, name),
            ),
        }
    }
}

/// What is needed of `all`: of two of one name, the last.
fn last<T: Clone>(all: &[T], name: impl Fn(&T) -> &str, needed: impl Fn(&str) -> bool) -> Vec<T> {
    let own = |(i, one): &(usize, &T)| {
        needed(name(one)) && !all[i + 1..].iter().any(|later| name(later) == name(one))
    };
    let held = all.iter().enumerate().filter(own);
    held.map(|(_, one)| one.clone()).collect()
}

/// An op or an input of a module.
pub(super) struct Part<'a> {
    pub module: &'a Arc<dyn Module>,
    pub name: &'a str,
}

impl Part<'_> {
    /// As a hash and a failure name it: `payments@1/charge`.
    pub(super) fn spelled(&self) -> String {
        let spec = self.module.spec();
        format!("{}@{}/{}", spec.name(), spec.version(), self.name)
    }
}

/// What the names of one document mean.
#[derive(Clone)]
pub(super) struct Bound {
    pub directors: Vec<(String, Child)>,
    tools: Vec<HeldTool>,
    pub modules: Vec<Arc<dyn Module>>,
    functions: Vec<Function>,
}

impl Bound {
    pub(super) fn child(&self, name: &str) -> Option<&Child> {
        let mut held = self.directors.iter();
        held.find(|(one, _)| one == name).map(|(_, child)| child)
    }

    pub(super) fn tools(&self) -> Vec<Tool> {
        self.tools
            .iter()
            .filter_map(|held| held.tool.clone())
            .collect()
    }

    pub(super) fn part<'a>(&'a self, name: &'a str) -> Option<Part<'a>> {
        let (module, name) = name.split_once(':')?;
        let mut held = self.modules.iter();
        let module = held.find(|held| held.spec().name() == module)?;
        Some(Part { module, name })
    }

    pub(super) fn tool(&self, name: &str) -> Option<&ToolDefinition> {
        let mut held = self.tools.iter().map(|held| &held.definition);
        held.find(|held| held.name == name)
    }

    pub(super) fn function(&self, name: &str) -> Option<&Function> {
        self.functions.iter().find(|one| one.name == name)
    }

    /// Calls a function the document names.
    pub(super) fn call(&self, name: &str, args: &[Value]) -> Result<Option<Value>, String> {
        match self.function(name) {
            Some(function) => function.call(args),
            None => Err(format!("no function {name} is held")),
        }
    }

    /// The hash of the document under these meanings, as every SDK makes it:
    /// each name replaced by what it stands for.
    pub(super) fn hash(&self, document: &WorkflowDocument) -> String {
        let mut whole = document.filled();
        if let Some(Value::Object(steps)) = whole.get_mut("steps") {
            for (id, step) in &document.flow().steps {
                self.spell(step, &mut steps[id]);
            }
        }
        if let Some(Value::Array(tools)) = whole.get_mut("tools") {
            for tool in tools {
                let mut held = self.tools.iter();
                if let Some(held) = held.find(|held| *tool == json!(held.definition.name)) {
                    *tool = json!(held.definition);
                }
            }
        }
        let text = format!("workflow:{}", jcs(&Value::Object(whole)));
        format!("sha256-{}", hex::encode(&sha256(text.as_bytes())))
    }

    fn spell(&self, step: &Step, written: &mut Value) {
        if let Some((Address::Name(name), _)) = step.child() {
            let mut child = Map::from_iter([("ref".to_owned(), json!(name))]);
            if let Some(hash) = self.child(name).and_then(Child::hash) {
                child.insert("hash".into(), json!(hash));
            }
            written[step.kind.name()] = Value::Object(child);
        }
        let part = |name: &str| json!(self.part(name).map(|part| part.spelled()));
        let function = |name: &str| json!(self.function(name).map(|one| &one.identity));
        match &step.kind {
            StepKind::Call(op) => written["call"] = part(op),
            StepKind::Receive { input, accepts, .. } => {
                written["receive"] = part(input);
                if let Some(accepts) = accepts {
                    written["where"] = function(accepts);
                }
            }
            StepKind::Compute(name) => written["compute"] = function(name),
            StepKind::Loop { again, carry, .. } => {
                written["while"] = function(again);
                if let Some(carry) = carry {
                    written["carry"] = function(carry);
                }
            }
            StepKind::Map { step, .. } => self.spell(step, &mut written["map"]),
            StepKind::Race(racers) => {
                for (name, racer) in racers {
                    self.spell(racer, &mut written["race"][name]);
                }
            }
            _ => {}
        }
    }
}
