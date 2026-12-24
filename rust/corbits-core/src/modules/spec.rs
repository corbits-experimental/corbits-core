//! What a module declares, checked as it is built.

use std::collections::{BTreeMap, HashSet};

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::Shape;
use crate::event::kind::{classify, KindOf};
use crate::event::text::ModuleName;
use crate::in_words::debug_in_words;

/// The largest version the format holds, `Number.MAX_SAFE_INTEGER`.
const MOST_VERSION: u64 = 9_007_199_254_740_991;

/// An op of a module: what it is called with, and what it answers.
#[derive(Clone, Debug, Deserialize)]
#[non_exhaustive]
pub struct ModuleOp {
    /// What a director's command must fit, or the run fails `invalid-commands`.
    pub input: Shape,
    /// What the adapter's answer must fit, or `invalid-output` is recorded in
    /// its place.
    pub output: Shape,
    /// Whether a call a crash interrupted may be made again under the same
    /// key; one that may not is recorded `interrupted`. An op read from JSON
    /// that does not say may not.
    #[serde(default)]
    pub idempotent: bool,
}

impl ModuleOp {
    /// An op that is not idempotent, the safe choice.
    pub fn new(input: impl Into<Shape>, output: impl Into<Shape>) -> Self {
        Self {
            input: input.into(),
            output: output.into(),
            idempotent: false,
        }
    }

    /// The op, which recovery may call again.
    pub fn idempotent(self) -> Self {
        Self {
            idempotent: true,
            ..self
        }
    }
}

/// What a module declares: its name, its version and the shapes of its
/// events, ops and inputs. A change to a shape, or to what the reducer makes
/// of it, is a new version.
///
/// ```
/// use corbits_core::modules::{ModuleOp, ModuleSpec, Shape};
///
/// let charge = Shape::object().required("amount", Shape::number());
/// let charged = Shape::object().required("chargeId", Shape::string());
/// let payments = ModuleSpec::builder("payments")
///     .version(2)
///     .reads([1])
///     .event("noted", Shape::object().required("text", Shape::string()))
///     .op("charge", ModuleOp::new(charge, charged).idempotent())
///     .build()?;
/// assert!(payments.reads_version(1));
/// # Ok::<(), corbits_core::modules::InvalidModule>(())
/// ```
#[derive(Clone, Debug)]
pub struct ModuleSpec {
    name: ModuleName,
    version: u64,
    reads: Vec<u64>,
    events: BTreeMap<String, Shape>,
    ops: BTreeMap<String, ModuleOp>,
    inputs: BTreeMap<String, Shape>,
}

/// Why a module cannot be: what [`ModuleSpecBuilder::build`] refuses.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("module {module}: {problem}")]
pub struct InvalidModule {
    pub(super) module: String,
    pub(super) problem: String,
}

debug_in_words!(InvalidModule);

impl ModuleSpec {
    /// A module of version 1 with no events, ops or inputs yet.
    pub fn builder(name: impl Into<String>) -> ModuleSpecBuilder {
        ModuleSpecBuilder {
            name: name.into(),
            version: 1,
            reads: Vec::new(),
            events: Vec::new(),
            ops: Vec::new(),
            inputs: Vec::new(),
        }
    }

    /// The name its kinds begin with, as in `payments:noted`.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The version a run whose director carries it declares.
    pub fn version(&self) -> u64 {
        self.version
    }

    /// The earlier versions whose events it reads too.
    pub fn reads(&self) -> &[u64] {
        &self.reads
    }

    /// The events a director may append, by local name.
    pub fn events(&self) -> &BTreeMap<String, Shape> {
        &self.events
    }

    /// The ops a director may call, by local name.
    pub fn ops(&self) -> &BTreeMap<String, ModuleOp> {
        &self.ops
    }

    /// The inputs a run may take, by local name.
    pub fn inputs(&self) -> &BTreeMap<String, Shape> {
        &self.inputs
    }

    /// Whether it reads what its version `version` wrote.
    pub fn reads_version(&self, version: u64) -> bool {
        version == self.version || self.reads.contains(&version)
    }

    /// The module as a reader in any language takes it.
    pub fn schema(&self) -> Value {
        let each = |shapes: &BTreeMap<String, Shape>| -> Map<String, Value> {
            let schema = |(name, shape): (&String, &Shape)| (name.clone(), shape.schema());
            shapes.iter().map(schema).collect()
        };
        let op = |(name, op): (&String, &ModuleOp)| {
            let schemas = json!({ "input": op.input.schema(), "output": op.output.schema() });
            (name.clone(), schemas)
        };
        let mut schema = json!({
            "name": self.name,
            "version": self.version,
            "events": each(&self.events),
            "ops": self.ops.iter().map(op).collect::<Map<_, _>>(),
            "inputs": each(&self.inputs),
        });
        if !self.reads.is_empty() {
            schema["reads"] = json!(self.reads);
        }
        schema
    }
}

/// A [`ModuleSpec`] in the making.
#[derive(Clone, Debug)]
#[must_use = "a module is declared once it is built"]
pub struct ModuleSpecBuilder {
    name: String,
    version: u64,
    reads: Vec<u64>,
    events: Vec<(String, Shape)>,
    ops: Vec<(String, ModuleOp)>,
    inputs: Vec<(String, Shape)>,
}

impl ModuleSpecBuilder {
    /// Its version, 1 unless given: from 1 to 2^53 - 1.
    pub fn version(self, version: u64) -> Self {
        Self { version, ..self }
    }

    /// The earlier versions whose events the reducer folds too. Without
    /// them a run written under one is refused rather than folded wrong.
    pub fn reads(self, versions: impl IntoIterator<Item = u64>) -> Self {
        Self {
            reads: versions.into_iter().collect(),
            ..self
        }
    }

    /// With an event a director may append, of the kind `<module>:<name>`.
    pub fn event(mut self, name: impl Into<String>, shape: impl Into<Shape>) -> Self {
        self.events.push((name.into(), shape.into()));
        self
    }

    /// With an op a director may call, of the kind `intent.<module>:<name>`.
    pub fn op(mut self, name: impl Into<String>, op: ModuleOp) -> Self {
        self.ops.push((name.into(), op));
        self
    }

    /// With an input a run may take, of the kind `input.<module>:<name>`.
    pub fn input(mut self, name: impl Into<String>, shape: impl Into<Shape>) -> Self {
        self.inputs.push((name.into(), shape.into()));
        self
    }

    /// The module, checked whole.
    ///
    /// # Errors
    ///
    /// When its name or a local name is none, a version is no version, it
    /// reads one that is not older than its own, or two things share a local
    /// name.
    pub fn build(self) -> Result<ModuleSpec, InvalidModule> {
        let invalid = |problem: String| InvalidModule {
            module: self.name.clone(),
            problem,
        };
        let name = ModuleName::new(&self.name).map_err(|error| invalid(error.to_string()))?;
        if !(1..=MOST_VERSION).contains(&self.version) {
            let version = self.version;
            return Err(invalid(format!(
                "version must be a positive integer a double holds, got {version}"
            )));
        }
        let older = |version: &&u64| !(1..self.version).contains(*version);
        if let Some(version) = self.reads.iter().find(older) {
            let current = self.version;
            return Err(invalid(format!(
                "reads lists the older versions it folds, each a positive integer below {current}, got {version}"
            )));
        }
        let shapes = self.events.iter().chain(&self.inputs).map(|(name, _)| name);
        let mut met = HashSet::new();
        for local in shapes.chain(self.ops.iter().map(|(name, _)| name)) {
            if !matches!(classify(&format!("{name}:{local}")), KindOf::Module { .. }) {
                return Err(invalid(format!(
                    "{local:?} is not a name: a lowercase letter, then letters, digits, _ and -"
                )));
            }
            if !met.insert(local) {
                return Err(invalid(format!(
                    "{local} names two of its events, ops and inputs"
                )));
            }
        }
        Ok(ModuleSpec {
            name,
            version: self.version,
            reads: self.reads,
            events: self.events.into_iter().collect(),
            ops: self.ops.into_iter().collect(),
            inputs: self.inputs.into_iter().collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_op_that_does_not_say_is_not_idempotent() {
        let op = json!({ "input": { "type": "string" }, "output": {} });
        let op: ModuleOp = serde_json::from_value(op).unwrap();
        assert!(!op.idempotent);
    }

    #[test]
    fn refuses_what_no_run_could_declare() {
        let notes = || ModuleSpec::builder("notes");
        let empty = Shape::object;
        let op = || ModuleOp::new(empty(), empty());
        let cases = [
            (ModuleSpec::builder("Notes"), "a module name must be"),
            (ModuleSpec::builder("input"), "a module name must be"),
            (notes().version(0), "version must be"),
            (notes().version(u64::MAX), "version must be"),
            (notes().version(2).reads([1, 2]), "got 2"),
            (notes().reads([0]), "got 0"),
            (notes().op("Charge", op()), "\"Charge\" is not a name"),
            (notes().event("a:b", empty()), "\"a:b\" is not a name"),
            (
                notes().event("kept", empty()).input("kept", empty()),
                "kept names two",
            ),
            (
                notes().event("kept", empty()).event("kept", empty()),
                "kept names two",
            ),
        ];
        for (builder, why) in cases {
            let error = builder.build().unwrap_err().to_string();
            assert!(
                error.starts_with("module ") && error.contains(why),
                "{error}"
            );
        }
        let built = notes().version(3).reads([1]).op("charge", op()).build();
        let built = built.unwrap();
        assert!(built.reads_version(1) && built.reads_version(3) && !built.reads_version(2));
    }
}
