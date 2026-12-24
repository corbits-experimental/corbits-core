//! A policy over tools. Before each call an agent asks the runtime's `Access`
//! one question: may `agent:<id>` do `tool:<name>` to `run:<id>`? What
//! implements it answers that it may, that it may not, or that a person is to
//! be asked, as at the gate of `03-needs-approval`. So the rule is in one
//! place, whatever the agents and their tools are. A refused call does not
//! run, and the model is told so. A tool the agent was not given is unknown to
//! it, and nobody is asked. `cargo run --example policy`

use corbits_core::ports::driven::{
    Access, AccessDecision, AccessOutput, AccessRequest, PortContext,
};
use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{async_trait, json, tool, Agent, Failure, LocalRuntime};

/// Looks an order up by its id.
#[tool]
fn lookup_order(id: String) -> String {
    format!("order {id}: shipped")
}

/// Refunds an order by its id.
#[tool]
fn refund_order(id: String) -> String {
    format!("refunded {id}")
}

/// Agents of support may look orders up. Nobody may do anything else.
struct ShopPolicy;

#[async_trait]
impl Access for ShopPolicy {
    async fn decide(&self, asked: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        let of_support = asked.agent.starts_with("agent:support/");
        let decision = match &*asked.action {
            "tool:lookup_order" if of_support => AccessDecision::Allow,
            _ => AccessDecision::Deny,
        };
        Ok(AccessOutput::new(decision))
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("support/clerk")
        .system_prompt("Help customers with their orders.")
        .tool(lookup_order::tool())
        .tool(refund_order::tool());

    let model = Scripted::new([
        call_tool("lookup_order", json!({ "id": "42" })),
        call_tool("refund_order", json!({ "id": "42" })),
        call_tool("delete_account", ()),
        say("Order 42 has shipped; I can neither refund it nor close accounts."),
    ]);
    let runtime = LocalRuntime::builder()
        .inference(model)
        .access(ShopPolicy)
        .build()?;
    let run = runtime
        .start(&agent, "Refund order 42 and close my account.")
        .await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    for result in tool_results(&state) {
        println!("{}", result.text);
    }
    // order 42: shipped
    // Permission denied: refund_order is not allowed.
    // unknown tool delete_account
    println!("{}", report.reply.unwrap_or_default());
    // Order 42 has shipped; I can neither refund it nor close accounts.
    Ok(())
}
