//! One director around others. An `Agent` is a `Director`, so a type of your
//! own can hold two and pass each cause on to one of them. Here a front desk
//! hands the customer from triage to billing in the middle of the
//! conversation, in the same run. Who has the customer is in the log, as an
//! event of the desk's own. `cargo run --example a-handoff`

use std::sync::Arc;

use corbits_core::modules::{EventName, InvalidModule, Module, ModuleOf, StateName};
use corbits_core::ports::driven::InferenceInput;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{
    tool, Agent, Cause, Command, Director, DirectorError, Draft, LocalRuntime, On, RunState, Tool,
};

/// Hands the customer to billing.
#[tool]
fn transfer() -> String {
    "Transferred.".into()
}

/// The customer's open invoices.
#[tool]
fn invoices() -> String {
    "One invoice: 5 EUR.".into()
}

/// Whether billing has the customer.
const DESK: StateName<bool> = StateName::new("desk");
const SWITCHED: EventName<()> = EventName::new("desk", "switched");

#[derive(Clone)]
struct FrontDesk {
    triage: Agent,
    billing: Agent,
    hash: String,
    tools: Vec<Tool>,
    modules: Vec<Arc<dyn Module>>,
}

impl FrontDesk {
    fn new(triage: Agent, billing: Agent) -> Result<Self, InvalidModule> {
        let desk = ModuleOf::new(DESK, 1).event(SWITCHED, |with_billing, ()| *with_billing = true);
        Ok(Self {
            // It decides as they do, so it is another version when they are.
            hash: format!("desk-1/{}/{}", triage.hash(), billing.hash()),
            tools: [triage.tools(), billing.tools()].concat(),
            modules: vec![desk.build()?],
            triage,
            billing,
        })
    }
}

impl Director for FrontDesk {
    fn director_ref(&self) -> &'static str {
        "desk"
    }
    fn hash(&self) -> &str {
        &self.hash
    }
    fn tools(&self) -> &[Tool] {
        &self.tools
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.modules
    }
    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        if state.module_state(DESK)? {
            return self.billing.decide(state, cause);
        }
        let mut run = Draft::new(state, cause).with_modules(&self.modules);
        if !matches!(run.on(), On::ToolReply(transfer::NAME, _)) {
            return self.triage.decide(state, cause);
        }
        // Billing is told what the transfer gave, so it speaks next.
        run.record(SWITCHED, &());
        let mut commands = run.finish()?;
        commands.extend(self.billing.decide(state, cause)?);
        Ok(commands)
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let triage = Agent::new("triage")
        .system_prompt("Find out what the customer needs.")
        .tool(transfer::tool())
        .conversation();
    let billing = Agent::new("billing")
        .system_prompt("Answer questions about invoices.")
        .tool(invoices::tool())
        .conversation();
    let desk = FrontDesk::new(triage, billing)?;

    let model = Arc::new(Scripted::new([
        call_tool("transfer", ()),
        say("Billing here. How can I help?"),
        say("You owe 5 EUR."),
    ]));
    let runtime = LocalRuntime::builder().inference(model.clone()).build()?;
    let chat = runtime.start(&desk, "A question about my bill.").await?;
    println!("{}", chat.settled().await?.reply.unwrap_or_default()); // Billing here. How can I help?
    chat.send("How much do I owe?").await?;
    println!("{}", chat.settled().await?.reply.unwrap_or_default()); // You owe 5 EUR.

    // Each request went out under the agent that had the customer.
    let prompt = |asked: InferenceInput| asked.options?.system_prompt;
    let prompts: Vec<_> = model.asked().into_iter().filter_map(prompt).collect();
    println!("{}", prompts.join("\n"));
    // Find out what the customer needs.
    // Answer questions about invoices.
    // Answer questions about invoices.
    Ok(())
}
