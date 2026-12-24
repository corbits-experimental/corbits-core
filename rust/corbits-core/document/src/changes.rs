//! What two documents differ in, and a document as a drawing.

use std::fmt::{self, Write as _};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::step::{Address, Step, StepKind};
use crate::WorkflowDocument;

/// One difference between two documents: see [`WorkflowDocument::changes`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct Change {
    /// What became of it.
    pub kind: ChangeKind,
    /// The step. None of the document's own `id`, `tools` and `output`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    /// The fields that differ, of a step or a document that changed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<String>,
}

/// What became of a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum ChangeKind {
    /// Only the newer has it.
    Added,
    /// Only the older has it.
    Removed,
    /// Both have it, and not alike.
    Changed,
}

/// `step charge changed: input, retry`
impl fmt::Display for Change {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.step {
            Some(step) => write!(f, "step {step} ")?,
            None => f.write_str("the document ")?,
        }
        match self.kind {
            ChangeKind::Added => f.write_str("added"),
            ChangeKind::Removed => f.write_str("removed"),
            ChangeKind::Changed => write!(f, "changed: {}", self.fields.join(", ")),
        }
    }
}

/// The keys whose values differ, in the order met.
fn differ(old: &Map<String, Value>, new: &Map<String, Value>, but: &str) -> Vec<String> {
    let gone = old.keys().filter(|key| old.get(*key) != new.get(*key));
    let come = new.keys().filter(|key| !old.contains_key(*key));
    let all = gone.chain(come).filter(|key| *key != but);
    all.cloned().collect()
}

impl WorkflowDocument {
    /// What is different in `newer`: the document's own fields, then each
    /// step. Nothing, of two that are equal: layout, the order of steps and
    /// a default written out are no difference.
    pub fn changes(&self, newer: &Self) -> Vec<Change> {
        let change = |kind, step: Option<&str>, fields| Change {
            kind,
            step: step.map(ToOwned::to_owned),
            fields,
        };
        let (old, new) = (self.filled(), newer.filled());
        let own = differ(&old, &new, "steps");
        let own = (!own.is_empty()).then(|| change(ChangeKind::Changed, None, own));
        let mut changes: Vec<Change> = own.into_iter().collect();
        for (id, _) in self.steps() {
            let (was, is) = (&old["steps"][id], new["steps"].get(id));
            match (was.as_object(), is.and_then(Value::as_object)) {
                (Some(was), Some(is)) => {
                    let fields = differ(was, is, "");
                    if !fields.is_empty() {
                        changes.push(change(ChangeKind::Changed, Some(id), fields));
                    }
                }
                _ => changes.push(change(ChangeKind::Removed, Some(id), Vec::new())),
            }
        }
        let added = newer.steps().filter(|(id, _)| self.step(id).is_none());
        changes.extend(added.map(|(id, _)| change(ChangeKind::Added, Some(id), Vec::new())));
        changes
    }

    /// Its steps as a [Mermaid](https://mermaid.js.org) flowchart: a line to
    /// each step from those it comes after, dashed to the one a failure goes
    /// to. A step with a `when` has pointed ends.
    pub fn to_mermaid(&self) -> String {
        let node = |id: &str| self.steps().position(|(one, _)| one == id);
        let node = |id: &str| format!("n{}", node(id).unwrap_or_default());
        let mut drawn = "flowchart LR\n".to_owned();
        for (id, step) in self.steps() {
            let label = format!("{id}: {}", called(step));
            let label = label.replace('"', "#quot;").replace('<', "#lt;");
            let (open, close) = if step.when.is_some() {
                ("{{", "}}")
            } else {
                ("[", "]")
            };
            let own = node(id);
            let _ = writeln!(drawn, "  {own}{open}\"{label}\"{close}");
            for before in &step.after {
                let _ = writeln!(drawn, "  {} --> {own}", node(before));
            }
            if let Some(to) = step.route() {
                let _ = writeln!(drawn, "  {own} -. fails .-> {}", node(to));
            }
        }
        drawn
    }
}

/// `tool refund`
fn called(step: &Step) -> String {
    let what = match &step.kind {
        StepKind::Tool(name) | StepKind::Call(name) | StepKind::Compute(name) => name.clone(),
        StepKind::Send { to, .. } => to.clone(),
        StepKind::Receive { input, .. } => input.clone(),
        StepKind::Run { director, .. } | StepKind::Loop { director, .. } => match director {
            Address::Name(name) => name.clone(),
            Address::Read { .. } => "as read".into(),
        },
        StepKind::Map { step, .. } => called(step),
        StepKind::Race(racers) => {
            let names: Vec<&str> = racers.iter().map(|(name, _)| name.as_str()).collect();
            names.join(", ")
        }
        StepKind::Wait(_) => String::new(),
    };
    format!("{} {what}", step.kind.name()).trim_end().to_owned()
}
