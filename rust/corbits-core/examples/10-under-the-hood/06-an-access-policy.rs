//! `Access` is the port that decides who may do what, asked before each call of
//! a tool. This adapter of it lets a coding agent write files, asks a person
//! before any shell command, and denies the rest, which the model is told. A
//! tool's own `needs_approval` does as much for one tool: a policy is for rules
//! that hold whatever the tools say. `cargo run --example an-access-policy`

use std::collections::HashMap;

use corbits_core::ports::driven::{
    Access, AccessDecision, AccessOutput, AccessRequest, PortContext,
};
use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{async_trait, json, tool, Agent, Failure, GateAnswer, LocalRuntime};

/// What an agent may do, by the name of the action. The rest is denied.
struct Rules(HashMap<&'static str, AccessDecision>);

#[async_trait]
impl Access for Rules {
    async fn decide(&self, asked: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        let rule = self.0.get(&*asked.action).copied();
        Ok(AccessOutput::new(rule.unwrap_or(AccessDecision::Deny)))
    }
}

/// Writes a file.
#[tool]
fn write_file(path: String, content: String) -> String {
    format!("wrote {} bytes to {path}", content.len())
}

/// Runs a shell command.
#[tool]
fn shell(command: String) -> String {
    format!("ran {command}")
}

/// Deletes a file.
#[tool]
fn delete_file(path: String) -> String {
    format!("deleted {path}")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("coder")
        .system_prompt("Write the code asked for, then run it.")
        .tool(write_file::tool())
        .tool(shell::tool())
        .tool(delete_file::tool());
    let model = Scripted::new([
        call_tool(
            "write_file",
            json!({ "path": "hello.sh", "content": "echo hello" }),
        ),
        call_tool("shell", json!({ "command": "sh hello.sh" })),
        call_tool("delete_file", json!({ "path": "hello.sh" })),
        say("It prints hello."),
    ]);
    let rules = Rules(HashMap::from([
        ("tool:write_file", AccessDecision::Allow),
        ("tool:shell", AccessDecision::Ask),
    ]));
    let runtime = LocalRuntime::builder()
        .inference(model)
        .access(rules)
        .build()?;

    let run = runtime.start(&agent, "Write hello.sh and run it.").await?;
    let gate = run.gate("shell").await?;
    let call = gate.call.as_ref().ok_or("it asks about no call")?;
    println!("may it {} {}?", call.name, call.arguments["command"]); // may it shell "sh hello.sh"?
    run.answer(&gate, GateAnswer::approved()).await?;
    run.ended().await?;

    let state = run.state().await?;
    let results = tool_results(&state);
    println!("{}", results[0].text); // wrote 10 bytes to hello.sh
    println!("{}", results[1].text); // ran sh hello.sh
    println!("{}", results[2].text); // Permission denied: delete_file is not allowed.
    Ok(())
}
