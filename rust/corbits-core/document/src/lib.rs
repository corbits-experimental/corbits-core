//! Workflows stored as JSON, as `corbits-core` reads them: parsed, checked
//! and described, with nothing that runs them. Use it through
//! `corbits_core::document`; on its own it is for a program that only edits
//! or checks documents.
#![warn(missing_docs)]

mod changes;
mod check;
mod notes;
mod order;
mod parse;
mod presence;
mod problem;
mod selector;
mod step;

use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Map, Value};

pub use changes::{Change, ChangeKind};
pub use problem::{InvalidDocument, Problem};
pub use selector::Selector;
pub use step::{Address, Due, Placement, Retry, Step, StepKind};

/// What the engine reads besides. No part of the API.
#[doc(hidden)]
pub mod engine {
    pub use crate::problem::hint;
    pub use crate::selector::{split_path, step_field, Read, Segment};
    pub use crate::{item_of, racer_ids, Flow};
}

/// The steps, checked and with what each reads filled in.
#[doc(hidden)]
#[derive(Clone, Debug)]
#[allow(clippy::exhaustive_structs, reason = "for the engine alone")]
#[allow(missing_docs, reason = "for the engine alone")]
pub struct Flow {
    pub id: String,
    /// In the order they were written, which only what is refused first
    /// follows: whatever reaches the log follows [`Flow::ids`].
    pub steps: Vec<(String, Step)>,
    pub tools: Option<Vec<String>>,
    pub output: Option<Selector>,
}

#[allow(missing_docs, reason = "for the engine alone")]
impl Flow {
    pub fn step(&self, id: &str) -> Option<&Step> {
        let held = self.steps.iter().find(|(name, _)| name == id);
        held.map(|(_, step)| step)
    }

    /// The steps' ids in ascending code-unit order, which for ids is their
    /// bytes'.
    pub fn ids(&self) -> Vec<&str> {
        sorted(&self.steps)
    }

    /// The steps that route their failure to `id`.
    pub fn sources(&self, id: &str) -> Vec<&str> {
        let routes = self
            .steps
            .iter()
            .filter(|(_, step)| step.route() == Some(id));
        let mut ids: Vec<&str> = routes.map(|(other, _)| other.as_str()).collect();
        ids.sort_unstable();
        ids
    }
}

fn sorted(steps: &[(String, Step)]) -> Vec<&str> {
    let mut ids: Vec<&str> = steps.iter().map(|(id, _)| id.as_str()).collect();
    ids.sort_unstable();
    ids
}

/// A race's racers, `<race>-<name>` each, in name order.
#[doc(hidden)]
pub fn racer_ids(race: &str, step: &Step) -> Vec<String> {
    let StepKind::Race(racers) = &step.kind else {
        return Vec::new();
    };
    let named = sorted(racers).into_iter();
    named.map(|name| format!("{race}-{name}")).collect()
}

/// The map and the index `<map>-<index>` spells.
#[doc(hidden)]
pub fn item_of(id: &str) -> Option<(&str, &str)> {
    let (map, index) = id.rsplit_once('-')?;
    let digits = !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit());
    (digits && !map.is_empty()).then_some((map, index))
}

/// A workflow that is data: the JSON document every Corbits SDK stores, read
/// and checked. One that is held here is a workflow: its steps are named
/// right, wait on each other in no cycle and can all run. What it cannot
/// know is whether the tools, directors, modules and functions it names are
/// there: ask `Registry::missing`, or have `Registry::load` bind them.
///
/// It is read from text ([`str::parse`]), from a value ([`from_json`]) and
/// by serde, so a web handler or a database row may hold one. It is written
/// as it was read.
///
/// Two are equal when they are the same workflow, whatever order and
/// spacing they were written in.
///
/// [`from_json`]: Self::from_json
#[derive(Clone)]
pub struct WorkflowDocument(Arc<Held>);

struct Held {
    written: Value,
    /// What it was read from, to tell a later problem's line.
    text: Option<String>,
    flow: Flow,
}

impl WorkflowDocument {
    /// The document this value is.
    ///
    /// # Errors
    ///
    /// When it is no workflow, with every problem of the first kind met.
    pub fn from_json(document: Value) -> Result<Self, InvalidDocument> {
        Self::read(document, None)
    }

    fn read(document: Value, text: Option<&str>) -> Result<Self, InvalidDocument> {
        let id = document["id"].as_str();
        let mut reader = parse::Reader::default();
        let flow = reader.flow(&document);
        let refused = |problems| {
            let refused = InvalidDocument::new(id, problems);
            Err(match text {
                Some(text) => refused.located(text),
                None => refused,
            })
        };
        let mut flow = match flow {
            Some(flow) if reader.problems.is_empty() => flow,
            _ => return refused(reader.problems),
        };
        let problems = check::check(&mut flow);
        if !problems.is_empty() {
            return refused(problems);
        }
        let written = document;
        let text = text.map(ToOwned::to_owned);
        Ok(Self(Arc::new(Held {
            written,
            text,
            flow,
        })))
    }

    /// Its id, which is the ref its runs are started of.
    pub fn id(&self) -> &str {
        &self.0.flow.id
    }

    /// Its steps, in the order they were written.
    pub fn steps(&self) -> impl Iterator<Item = (&str, &Step)> {
        let steps = self.0.flow.steps.iter();
        steps.map(|(id, step)| (id.as_str(), step))
    }

    /// The step of this id.
    pub fn step(&self, id: &str) -> Option<&Step> {
        self.0.flow.step(id)
    }

    /// The tools it lists: those its steps may call. None when it lists
    /// none, and its steps then may call any.
    pub fn tools(&self) -> Option<&[String]> {
        self.0.flow.tools.as_deref()
    }

    /// What a run of it completes with. None for every completed step's
    /// output by the step's id.
    pub fn output(&self) -> Option<&Selector> {
        self.0.flow.output.as_ref()
    }

    /// What to look at in a document that is a workflow all the same: a step
    /// that is skipped with the one it comes after, an output that has no
    /// value when a step is skipped. Each may be meant.
    /// `Registry::notes` adds what only the program knows.
    pub fn notes(&self) -> Vec<Problem> {
        let defaulted = |id: &str| self.0.written["steps"][id].get("input").is_none();
        self.located(notes::notes(&self.0.flow, &defaulted))
    }

    /// Everything it names that is not in it: each once, with the steps that
    /// do, in the order of kind and name.
    pub fn needs(&self) -> Vec<Need> {
        let mut needs: Vec<Need> = Vec::new();
        for Named {
            kind, name, step, ..
        } in self.names()
        {
            let found = needs.iter_mut().find(|n| n.kind == kind && n.name == name);
            match found {
                Some(need) => need.steps.extend(step),
                None => needs.push(Need {
                    kind,
                    name: name.into(),
                    steps: step.into_iter().collect(),
                }),
            }
        }
        for need in &mut needs {
            need.steps.dedup();
        }
        needs.sort_by(|a, b| (a.kind, &a.name).cmp(&(b.kind, &b.name)));
        needs
    }

    /// Each name that is not of the document's own, where it is written.
    #[doc(hidden)]
    pub fn names(&self) -> Vec<Named<'_>> {
        fn step<'a>(all: &mut Vec<Named<'a>>, id: &str, at: &str, of: &'a Step) {
            let mut add = |kind, field: &str, name: &'a str| {
                let (step, at) = (Some(id.to_owned()), format!("{at}/{field}"));
                all.push(Named {
                    kind,
                    name,
                    step,
                    at,
                });
            };
            if let Some((Address::Name(name), _)) = of.child() {
                add(NeedKind::Director, of.kind.name(), name);
            }
            match &of.kind {
                StepKind::Tool(name) => add(NeedKind::Tool, "tool", name),
                StepKind::Call(name) => add(NeedKind::Op, "call", name),
                StepKind::Compute(name) => add(NeedKind::Function, "compute", name),
                StepKind::Receive { input, accepts } => {
                    add(NeedKind::Input, "receive", input);
                    if let Some(name) = accepts {
                        add(NeedKind::Function, "where", name);
                    }
                }
                StepKind::Loop { again, carry, .. } => {
                    add(NeedKind::Function, "while", again);
                    if let Some(name) = carry {
                        add(NeedKind::Function, "carry", name);
                    }
                }
                _ => {}
            }
            for (racer, inner) in of.inner() {
                let id = racer.map_or_else(|| id.to_owned(), |racer| format!("{id}-{racer}"));
                step(all, &id, &step::inner_at(at, racer), inner);
            }
        }
        let mut all = Vec::new();
        for (id, one) in self.steps() {
            step(&mut all, id, &format!("/steps/{}", problem::part(id)), one);
        }
        for (n, name) in self.tools().unwrap_or_default().iter().enumerate() {
            all.push(Named {
                kind: NeedKind::Tool,
                name,
                step: None,
                at: format!("/tools/{n}"),
            });
        }
        all
    }

    /// `problems` as those of this document, each with its line when it was
    /// read from text.
    #[doc(hidden)]
    pub fn refused(&self, problems: Vec<Problem>) -> InvalidDocument {
        let refused = InvalidDocument::new(Some(self.id()), problems);
        match &self.0.text {
            Some(text) => refused.located(text),
            None => refused,
        }
    }

    /// `problems`, each with its line when this was read from text.
    #[doc(hidden)]
    pub fn located(&self, problems: Vec<Problem>) -> Vec<Problem> {
        self.refused(problems).problems().to_vec()
    }

    /// The document as it was read.
    pub fn as_json(&self) -> &Value {
        &self.0.written
    }

    /// The JSON Schema of every such document, for a model or an editor that
    /// writes one: what it says is the form alone, and
    /// [`from_json`](Self::from_json) checks the rest.
    #[allow(clippy::missing_panics_doc, reason = "it is JSON")]
    pub fn schema() -> Value {
        serde_json::from_str(include_str!("workflow-stored.schema.json")).expect("a schema")
    }

    #[doc(hidden)]
    pub fn flow(&self) -> &Flow {
        &self.0.flow
    }

    /// As it is hashed, names still names: each step after what it reads,
    /// default inputs filled in.
    #[doc(hidden)]
    pub fn filled(&self) -> Map<String, Value> {
        let flow = &self.0.flow;
        let step = |(id, step): &(String, Step)| {
            let mut fields = self.0.written["steps"][id]
                .as_object()
                .cloned()
                .unwrap_or_default();
            if step.after.is_empty() {
                fields.shift_remove("after");
            } else {
                fields.insert("after".into(), json!(step.after));
            }
            if let (Some(Selector::From(path)), false) = (&step.input, fields.contains_key("input"))
            {
                fields.insert("input".into(), json!({ "from": path }));
            }
            (id.clone(), Value::Object(fields))
        };
        let steps: Map<String, Value> = flow.steps.iter().map(step).collect();
        let mut filled = Map::new();
        filled.insert("id".into(), json!(flow.id));
        filled.insert("steps".into(), Value::Object(steps));
        if let Some(tools) = &flow.tools {
            filled.insert("tools".into(), json!(tools));
        }
        if let Some(output) = self.0.written.get("output") {
            filled.insert("output".into(), output.clone());
        }
        filled
    }

    /// What `include_workflow_document!` found right when the program was compiled.
    #[doc(hidden)]
    #[track_caller]
    pub fn __checked(text: &str) -> Self {
        text.parse().unwrap_or_else(|why| panic!("{why}"))
    }
}

impl FromStr for WorkflowDocument {
    type Err = InvalidDocument;

    /// The document this text is, each problem with its line and column.
    fn from_str(text: &str) -> Result<Self, InvalidDocument> {
        match serde_json::from_str(text) {
            Ok(document) => Self::read(document, Some(text)),
            Err(why) => {
                let mut problem =
                    Problem::new("not-a-workflow", "", format!("it is not JSON: {why}"));
                // serde_json's words end in the place already.
                let said = problem
                    .message
                    .split(" at line ")
                    .next()
                    .unwrap_or_default();
                problem.message = String::from(said);
                (problem.line, problem.column) = (Some(why.line()), Some(why.column()));
                Err(InvalidDocument::new(None, vec![problem]))
            }
        }
    }
}

impl TryFrom<Value> for WorkflowDocument {
    type Error = InvalidDocument;

    fn try_from(document: Value) -> Result<Self, InvalidDocument> {
        Self::from_json(document)
    }
}

impl Serialize for WorkflowDocument {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.written.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for WorkflowDocument {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let document = Value::deserialize(deserializer)?;
        Self::from_json(document).map_err(serde::de::Error::custom)
    }
}

impl PartialEq for WorkflowDocument {
    fn eq(&self, other: &Self) -> bool {
        self.filled() == other.filled()
    }
}

impl fmt::Debug for WorkflowDocument {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "WorkflowDocument({})", self.id())
    }
}

/// As indented JSON.
impl fmt::Display for WorkflowDocument {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:#}", self.0.written)
    }
}

/// A name, where it is written, and the step that says it.
#[doc(hidden)]
#[derive(Debug)]
#[allow(clippy::exhaustive_structs, reason = "for the engine alone")]
#[allow(missing_docs, reason = "for the engine alone")]
pub struct Named<'a> {
    pub kind: NeedKind,
    pub name: &'a str,
    pub step: Option<String>,
    pub at: String,
}

/// Something a document names, which whoever runs it must have.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct Need {
    /// What it is.
    pub kind: NeedKind,
    /// Its name, `<module>:<name>` of an op and an input.
    pub name: String,
    /// The steps that name it; a race's racer is `<race>-<racer>`. None of a
    /// tool that is only listed.
    pub steps: Vec<String>,
}

/// What a document may name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum NeedKind {
    /// An agent, a workflow or any other director, by its ref.
    Director,
    /// A tool.
    Tool,
    /// A module's op.
    Op,
    /// A module's input.
    Input,
    /// A pure function.
    Function,
}

impl fmt::Display for NeedKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            // Those who write documents know the two by these names.
            NeedKind::Director => "agent or workflow",
            NeedKind::Tool => "tool",
            NeedKind::Op => "op",
            NeedKind::Input => "input",
            NeedKind::Function => "function",
        })
    }
}

/// `tool refund, for step refund`
impl fmt::Display for Need {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.kind, self.name)?;
        match &self.steps[..] {
            [] => Ok(()),
            [one] => write!(f, ", for step {one}"),
            many => write!(f, ", for steps {}", many.join(", ")),
        }
    }
}
