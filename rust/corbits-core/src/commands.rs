//! Whether what a director's `decide` answered is commands (§5): judged
//! whole before any of it is appended.

use serde_json::Value;

use crate::director::{Command, Director};
use crate::event::kind::{classify, Class, KindOf};
use crate::event::Op;
use crate::in_words::debug_in_words;
use crate::modules::Module;
use crate::transition::UNSERVED_CODES;

/// Why a director's commands are none a run may take: the run fails
/// `invalid-commands` with these words.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct InvalidCommands(String);

debug_in_words!(InvalidCommands);

/// Whether a run may take what `director` answered, as the executor judges
/// it before any of it is appended. A test of a director asks this of the
/// commands it decides.
///
/// # Errors
///
/// The first thing wrong: more than one end of the run, an op, event or
/// module the director does not have, data its module's shape does not take,
/// or an event the executor or the node appends.
pub fn check_commands(
    commands: &[Command],
    director: &dyn Director,
) -> Result<(), InvalidCommands> {
    let commands: Vec<Value> = commands.iter().map(Command::to_json).collect();
    let modules: Vec<&dyn Module> = director.modules().iter().map(AsRef::as_ref).collect();
    check_written(&commands, director.director_ref(), &modules)
}

/// [`check_commands`] on the commands as JSON, which directors in other
/// languages write.
///
/// # Errors
///
/// As [`check_commands`] does.
pub fn check_written(
    commands: &[Value],
    director_ref: &str,
    modules: &[&dyn Module],
) -> Result<(), InvalidCommands> {
    let ends = |command: &&Value| command["type"] == "complete" || command["type"] == "fail";
    if commands.iter().filter(ends).count() > 1 {
        return Err(InvalidCommands("more than one complete or fail".into()));
    }
    let judge = |command: &Value| match command["type"].as_str().unwrap_or_default() {
        "complete" => None,
        "fail" => failed(command),
        "issue" => issued(command),
        "append" => appended(command["event"]["kind"].as_str().unwrap_or_default()),
        "module" => of_module(command, director_ref, modules),
        other => Some(format!(
            "a command of type {other}, which is none of append, issue, module, complete and fail"
        )),
    };
    let problem = commands.iter().find_map(judge);
    problem.map_or(Ok(()), |problem| Err(InvalidCommands(problem)))
}

fn failed(command: &Value) -> Option<String> {
    let code = command["error"]["code"].as_str()?;
    UNSERVED_CODES
        .contains(&code)
        .then(|| format!("fail with code {code}, which the node gives"))
}

fn issued(command: &Value) -> Option<String> {
    let text = |key: &str| command[key].as_str().unwrap_or_default();
    let name = format!("{}.{}", text("port"), text("op"));
    (Op::parse(&name).is_none()).then(|| format!("issue for {name}, which is not in PORT_OPS"))
}

fn appended(kind: &str) -> Option<String> {
    if !matches!(classify(kind), KindOf::Kernel(Class::Decision)) {
        return Some(format!("append of {kind}, which is not a decision"));
    }
    match kind {
        "run.completed" | "run.failed" | "run.cancelled" | "director.resolved" => {
            Some(format!("append of {kind}, which the executor appends"))
        }
        "values.erased" => Some(format!("append of {kind}, which the node appends")),
        _ => None,
    }
}

fn of_module(command: &Value, director_ref: &str, modules: &[&dyn Module]) -> Option<String> {
    let kind = command["kind"].as_str().unwrap_or_default();
    let (class, module, name) = match classify(kind) {
        KindOf::Module {
            class,
            module,
            name,
        } if matches!(class, Class::Decision | Class::Intent) => (class, module, name),
        _ => {
            return Some(format!(
                "module command of {kind}, which is not a module's event or op"
            ))
        }
    };
    let Some(held) = modules.iter().find(|held| held.spec().name() == module) else {
        return Some(format!(
            "module command of {kind}: director {director_ref} carries no module {module}"
        ));
    };
    let spec = held.spec();
    let (what, shape) = match class {
        Class::Intent => ("op", spec.ops().get(name).map(|op| &op.input)),
        _ => ("event", spec.events().get(name)),
    };
    let Some(shape) = shape else {
        return Some(format!(
            "module command of {kind}: {module} has no {what} {name}"
        ));
    };
    let issues = shape.issues(&command["data"]);
    (!issues.is_empty()).then(|| format!("{kind}: {}", issues.join("; ")))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn says_why_a_command_is_none_a_run_may_take() {
        let append = |kind: &str| json!({ "type": "append", "event": { "kind": kind } });
        let cases = [
            (json!({ "type": "wait" }), "a command of type wait"),
            (json!(3), "a command of type ,"),
            (
                json!({ "type": "fail", "error": { "code": "unserved-after-start" } }),
                "which the node gives",
            ),
            (
                json!({ "type": "issue", "port": "tools", "op": "nap" }),
                "issue for tools.nap",
            ),
            (append("input.timer"), "which is not a decision"),
            (append("run.completed"), "which the executor appends"),
            (append("values.erased"), "which the node appends"),
            (
                json!({ "type": "module", "kind": "outcome.notes:kept" }),
                "which is not a module's event or op",
            ),
            (
                json!({ "type": "module", "kind": "notes:kept" }),
                "carries no module notes",
            ),
        ];
        for (command, why) in cases {
            let error = check_written(&[command], "a", &[]).unwrap_err().to_string();
            assert!(error.contains(why), "{error}");
        }
        let complete = json!({ "type": "complete" });
        assert!(check_written(std::slice::from_ref(&complete), "a", &[]).is_ok());
        assert!(check_written(&[complete.clone(), complete], "a", &[]).is_err());
    }
}
