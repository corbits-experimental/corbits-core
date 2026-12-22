//! Whether what a director's `decide` answered is commands (§5): judged
//! whole before any of it is appended.

use serde_json::Value;

use crate::event::kind::{classify, Class, KindOf};
use crate::event::Op;
use crate::modules::Module;
use crate::node::unserved::UNSERVED_CODES;

/// Why `commands` are none a run may take, or `None`.
pub fn commands_problem(
    commands: &[Value],
    director_ref: &str,
    modules: &[&dyn Module],
) -> Option<String> {
    let ends = |command: &&Value| command["type"] == "complete" || command["type"] == "fail";
    if commands.iter().filter(ends).count() > 1 {
        return Some("more than one complete or fail".into());
    }
    let judge = |command: &Value| match command["type"].as_str().unwrap_or_default() {
        "complete" => None,
        "fail" => failed(command),
        "issue" => issued(command),
        "append" => appended(command["event"]["kind"].as_str().unwrap_or_default()),
        "module" => of_module(command, director_ref, modules),
        other => Some(format!("a command of type {other}, which is none of §5")),
    };
    commands.iter().find_map(judge)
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
    let Some(held) = modules.iter().find(|held| held.spec().name == module) else {
        return Some(format!(
            "module command of {kind}: director {director_ref} carries no module {module}"
        ));
    };
    let spec = held.spec();
    let (what, shape) = match class {
        Class::Intent => ("op", spec.ops.get(name).map(|op| &op.input)),
        _ => ("event", spec.events.get(name)),
    };
    let Some(shape) = shape else {
        return Some(format!(
            "module command of {kind}: {module} has no {what} {name}"
        ));
    };
    let issues = shape.issues(&command["data"]);
    (!issues.is_empty()).then(|| format!("{kind}: {}", issues.join("; ")))
}
