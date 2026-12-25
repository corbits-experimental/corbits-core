//! What the workflow has of what a step asks for: it is refused a new step
//! that nothing here could make. One that its run's log holds goes on by the
//! log, and an attempt of it that comes due in such code fails at once.

use std::fmt;
use std::sync::Arc;

use serde_json::Value;

use super::changed::is_same;
use super::format::{attempt_of, NAME};
use super::record::{Child, Op, Record, What};
use crate::director::Director;
use crate::event::kind::{classify, KindOf};
use crate::event::shapes::{InferenceSourceRef, ModuleRef, Ref};
use crate::event::{Failure, Name};
use crate::modules::{Module, ModuleSpec, Shape};
use crate::state::RunState;
use crate::tool::Tool;

/// The code of a step refused, or of an attempt that failed at once, since
/// the workflow lacks what it asks for: an op or an input of a module it was
/// not given with [`Workflow::module`](crate::Workflow::module), or a child
/// it was not given with [`Workflow::child`](crate::Workflow::child). So does a
/// call of a tool whose undo is a call of another that nobody has. Deploy it with
/// that. A step already in the log is not refused: it gives what it
/// gave, or is waited for, and only an attempt that comes due meanwhile fails
/// so. With a [`retry`](super::Step::retry) its next attempt makes it, once
/// the code has what it takes.
///
/// ```
/// use corbits_core::modules::OpName;
/// use corbits_core::workflow::{INVALID_ARGUMENTS, NOT_CARRIED};
/// use corbits_core::{Failure, Flow};
/// use serde_json::json;
///
/// const CHARGE: OpName<serde_json::Value, String> = OpName::new("payments", "charge");
///
/// async fn pay(flow: Flow, cents: u32) -> Result<String, Failure> {
///     match flow.call_op(CHARGE, &json!({ "amount": cents })).await {
///         // It was never made, so there is nothing to undo.
///         Err(why) if why.code() == Some(NOT_CARRIED) => Ok("by invoice".into()),
///         Err(why) if why.code() == Some(INVALID_ARGUMENTS) => {
///             Err(Failure::new("bad-amount", why.message))
///         }
///         paid => paid,
///     }
/// }
/// ```
pub const NOT_CARRIED: &str = "not-carried";

/// The code of a step refused since the module of the op it calls does not
/// take what the op is handed. The message says what is wrong where.
pub const INVALID_ARGUMENTS: &str = "invalid-arguments";

/// The tool that is the undo of the step whose call this is, by the step's own
/// record in the log.
pub(crate) fn undo_tool_of_call(state: &RunState, intent_id: &str) -> Option<String> {
    let (step, _) = attempt_of(intent_id)?;
    // Without the module the step is no workflow's.
    state.modules.get(NAME)?;
    undo_tool(step, state.steps.get(step)?.input.as_ref()?)
}

/// The tool that is the undo of the step of this record.
pub(crate) fn undo_tool(step: &str, record: &Ref) -> Option<String> {
    match Record::of(step, record)?.undo?.what {
        What::Call(call) => Some(call.tool),
        _ => None,
    }
}

/// Why a step is not made whose undo is a call of a tool that is not there.
pub(crate) fn not_carried_undo(tool: &str) -> Failure {
    let why = format!(
        "the call was not made, for nobody has the tool {tool} that would undo it: give it to \
         the workflow by `.tool(..)`, or to the builder by `.tools(..)`"
    );
    Failure::new(NOT_CARRIED, why)
}

/// A thing the workflow does not have.
struct Lack {
    what: String,
    /// What to do about it.
    mend: String,
}

impl fmt::Display for Lack {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self { what, mend } = self;
        write!(f, "the director of this run carries no {what}: {mend}")
    }
}

/// Why a step cannot be made.
enum Unmet<'r> {
    Lack(Lack),
    /// The op's module does not take them, for these issues.
    Arguments(&'r Op, String),
}

type Judge = fn(&Shape, &Value) -> Vec<String>;

/// What a workflow was put together with, beside its function.
#[derive(Clone)]
pub(super) struct Parts {
    pub id: String,
    pub version: String,
    pub hash: String,
    pub source: InferenceSourceRef,
    pub tools: Vec<Tool>,
    pub children: Vec<Arc<dyn Director>>,
    pub modules: Vec<Arc<dyn Module>>,
}

/// What the workflow has, and what of it the run knows.
pub(super) struct Carried {
    pub parts: Arc<Parts>,
    /// None where all it has will be.
    declared: Option<Vec<ModuleRef>>,
}

impl Carried {
    /// For a run that this workflow decides. What counts is what the run
    /// declares: the kernel takes no event of any other module.
    pub fn by(parts: &Arc<Parts>, state: &RunState) -> Self {
        Self {
            parts: parts.clone(),
            declared: Some(state.status.modules.clone().unwrap_or_default()),
        }
    }

    /// For a run that this workflow would take over, and declare all it has.
    pub fn whole(parts: &Arc<Parts>) -> Self {
        Self {
            parts: parts.clone(),
            declared: None,
        }
    }

    /// What the workflow has of the module.
    fn held(&self, name: &str) -> Option<&ModuleSpec> {
        let mut specs = self.parts.modules.iter().map(|module| module.spec());
        specs.find(|spec| spec.name() == name)
    }

    /// The module, where the run declares it as the workflow has it.
    fn module(&self, name: &str) -> Result<&ModuleSpec, Lack> {
        let what = || format!("module {name:?}");
        let spec = self.held(name).ok_or_else(|| Lack {
            what: what(),
            mend: "give the workflow one with .module(..)".into(),
        })?;
        let is_it = |of: &ModuleRef| of.name.as_str() == name && of.version == spec.version();
        let declared = self.declared.as_ref();
        if declared.is_none_or(|declared| declared.iter().any(is_it)) {
            return Ok(spec);
        }
        Err(Lack {
            what: what(),
            mend: format!(
                "the workflow has version {} of it, which the run learns of once that is \
                 deployed under a new version of its own",
                spec.version()
            ),
        })
    }

    /// Whether the op's module declares it idempotent.
    pub fn is_idempotent(&self, op: &Op) -> bool {
        let held = self.held(&op.module);
        held.and_then(|spec| spec.ops().get(&op.op))
            .is_some_and(|op| op.idempotent)
    }

    /// What is not here that would have to do this.
    fn check_held(&self, what: &What) -> Result<(), Lack> {
        match what {
            What::Op(Op { module, op, .. }) => {
                if self.module(module)?.ops().contains_key(op) {
                    return Ok(());
                }
                Err(Lack {
                    what: format!("op {:?}", format!("{module}:{op}")),
                    mend: "the module the workflow was given has none of that name: \
                           deploy one that has it"
                        .into(),
                })
            }
            What::Input(input) => match classify(&input.kind) {
                KindOf::Module { module, .. } => self.module(module).map(drop),
                _ => Ok(()),
            },
            What::Child(Child { director, .. }) => {
                let mut children = self.parts.children.iter();
                let is_held = children.any(|held| held.director_ref() == director);
                if is_held && Name::new(director.as_str()).is_ok() {
                    return Ok(());
                }
                Err(Lack {
                    what: format!("director {director:?}"),
                    mend: "give the workflow the one it starts with .child(..)".into(),
                })
            }
            _ => Ok(()),
        }
    }

    /// Whether the op's module takes what it is handed.
    fn check_arguments<'r>(&self, what: &'r What, judge: Judge) -> Result<(), Unmet<'r>> {
        let What::Op(asked) = what else {
            return Ok(());
        };
        let op = self
            .held(&asked.module)
            .and_then(|spec| spec.ops().get(&asked.op));
        let with = asked.with.as_ref().unwrap_or(&Value::Null);
        let issues = op.map(|op| judge(&op.input, with));
        match issues.unwrap_or_default() {
            issues if issues.is_empty() => Ok(()),
            issues => Err(Unmet::Arguments(asked, issues.join("; "))),
        }
    }

    /// Whether the step can be made as the function asks for it, and its undo
    /// too.
    pub fn check_asked(&self, record: &Record) -> Result<(), Failure> {
        self.check(record, Shape::issues)
            .map_err(|unmet| match unmet {
                Unmet::Lack(lack) => Failure::new(NOT_CARRIED, lack.to_string()),
                Unmet::Arguments(op, issues) => {
                    let (module, op) = (&op.module, &op.op);
                    let why = format!("{module}:{op} does not take this: {issues}");
                    Failure::new(INVALID_ARGUMENTS, why)
                }
            })
    }

    /// Whether an attempt that is due can be made. Other code may have begun
    /// the step, so what does not fit is a thing this lacks.
    pub fn check_due(&self, record: &Record) -> Result<(), Failure> {
        // The record holds the value, so its error need not.
        let checked = self.check(record, Shape::issues_by_kind);
        checked.map_err(|unmet| {
            let why = match unmet {
                Unmet::Lack(lack) => lack.to_string(),
                Unmet::Arguments(op, issues) => {
                    format!("intent.{}:{}: {issues}", op.module, op.op)
                }
            };
            Failure::new(NOT_CARRIED, why)
        })
    }

    fn check<'r>(&self, record: &'r Record, judge: Judge) -> Result<(), Unmet<'r>> {
        let undo = record.undo.as_deref();
        let both = || [Some(record), undo].into_iter().flatten();
        for one in both() {
            self.check_held(&one.what).map_err(Unmet::Lack)?;
        }
        // The output an undo is to be given may be what is missing yet.
        for one in both().filter(|one| one.output_as.is_none()) {
            self.check_arguments(&one.what, judge)?;
        }
        Ok(())
    }

    /// Whether the log's step `held` is the very one the function asks for
    /// `now` and is refused. Its undo has to be the log's too where that is
    /// what lacks: the step alone may be asked for a second time without it.
    pub fn is_held_as(&self, held: &Record, now: &Record) -> bool {
        is_same(held, now)
            && now.undo.as_deref().is_none_or(|undo| {
                let is_held = held.undo.as_deref().is_some_and(|held| is_same(held, undo));
                is_held || self.check(undo, Shape::issues).is_ok()
            })
    }
}
