//! A spending limit that a person can raise. Before each request to the model
//! the loop reads what the run has spent. Past the limit it asks a person, and
//! the run waits at a gate whose request says why. Their yes is recorded as a
//! raise, and the request goes out. `cargo run --example a-budget-that-asks`

use corbits_core::event::port::InferenceIssued;
use corbits_core::event::shapes::Turn;
use corbits_core::modules::{EventName, InvalidModule, ModuleOf, StateName};
use corbits_core::readers::total_usage;
use corbits_core::testing::{say, Scripted};
use corbits_core::{
    json, DirectorError, DirectorFn, Draft, Failure, Gate, GateAnswer, LocalRuntime, On, Principal,
    Shaped,
};
use serde::{Deserialize, Serialize};

/// The tokens a run may spend, and may spend more with each raise.
const LIMIT: u32 = 100;

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Raise {
    by: Option<String>,
    tokens: u32,
}

const BUDGET: StateName<Vec<Raise>> = StateName::new("budget");
const RAISED: EventName<Raise> = EventName::new("budget", "raised");
const OVER: &str = "over-budget";

fn infer(run: &mut Draft<'_>) {
    run.infer(InferenceIssued::new("default".into(), Vec::new()));
}

fn ask_within_budget(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    let usage = total_usage(run.state());
    let spent = usage.input.get() + usage.output.get();
    let raised = run.module_state(BUDGET)?;
    let limit = LIMIT + raised.iter().map(|raise| raise.tokens).sum::<u32>();
    if spent < f64::from(limit) {
        infer(run);
    } else {
        let request = json!({ "spent": spent, "limit": limit });
        run.open_gate(Gate::approval(OVER).request(request));
    }
    Ok(())
}

fn research(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    let now = run.now().clone();
    match run.on() {
        On::Started => {
            let question: String = run.input()?;
            run.turn(Turn::user(question, now));
            ask_within_budget(run)?;
        }
        On::Message(said) => {
            let text = said.message.content.clone().unwrap_or_default();
            run.turn(Turn::user(text, now));
            ask_within_budget(run)?;
        }
        On::Answer(OVER, answer) => {
            run.close_gate(OVER);
            if !answer.is_approved() {
                run.fail(Failure::new("budget", "the budget was not raised"));
                return Ok(());
            }
            let by = answer.principal.as_ref().map(ToString::to_string);
            run.record(RAISED, &Raise { by, tokens: LIMIT });
            infer(run);
        }
        On::ModelReply(reply) => run.turn(reply?.turn.clone()),
        _ => {}
    }
    Ok(())
}

fn researcher() -> Result<DirectorFn, InvalidModule> {
    let budget = ModuleOf::new(BUDGET, 1).event(RAISED, |raises, raise| raises.push(raise));
    Ok(DirectorFn::new("researcher", "1", research).module(budget.build()?))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new([
        say("Reply 1.").costing(90, 30),
        say("Reply 2.").costing(90, 30),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime
        .start(&researcher()?, "Find sources on tides.")
        .await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Reply 1.

    run.send("Compare them.").await?;
    let gate = run.gate(OVER).await?;
    println!("{}", json!(gate.request)); // {"spent":120,"limit":100}

    let yes = GateAnswer::approved().by(Principal::new("pat")?);
    run.answer(&gate, yes).await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Reply 2.
    println!("{:?}", run.state().await?.module_state(BUDGET)?); // [Raise { by: Some("pat"), tokens: 100 }]
    Ok(())
}
