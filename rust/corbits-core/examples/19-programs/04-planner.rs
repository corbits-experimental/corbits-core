//! A report written by a team. A model plans it, one agent writes each part,
//! a second model reviews the whole, and the parts are written again for as
//! long as the review asks for it, three times at most. A person says yes
//! before it is published. `cargo run --example planner`
//!
//! It prints:
//!
//! ```text
//! "## History\nA shorter part.\n## Today\nA shorter part."
//! ## History
//! A shorter part.
//! ## Today
//! A shorter part.
//! https://example.com/kettles
//! ```

use std::time::Duration;

use corbits_core::testing::{say, ScriptedBy};
use corbits_core::workflow::at_most;
use corbits_core::{
    json, tool, Agent, DirectorName, Failure, Flow, Gate, GateAnswer, LocalRuntime, Shaped,
    Workflow,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
struct Plan {
    title: String,
    /// One writer takes each.
    parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
struct Part {
    heading: String,
    /// What the part must say.
    brief: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
struct Review {
    publish: bool,
    /// What to change, when it is not to be published yet.
    notes: String,
}

#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Published {
    url: String,
}

/// What a writer is handed.
#[derive(Serialize)]
struct Brief {
    report: String,
    part: Part,
    /// What it said last time, and what is to change.
    before: Option<String>,
    notes: Option<String>,
}

const WRITER: DirectorName<Brief> = DirectorName::new("writer");
const EDITOR: &str = "editor";
const REVISIONS: usize = 3;
const AT_ONCE: usize = 8;
const WRITING: Duration = Duration::from_secs(10 * 60);

async fn report(flow: Flow, topic: String) -> Result<Published, Failure> {
    let plan: Plan = flow.prompt("Plan a short report.", topic).read().await?;

    let mut texts: Vec<Option<String>> = vec![None; plan.parts.len()];
    let mut notes: Option<String> = None;
    let mut round = 0;
    let (body, review) = loop {
        write(&flow, &plan, round, notes.as_deref(), &mut texts).await?;
        let body = body(&plan, &texts);
        let review: Review = flow.prompt("Review the report.", &body).read().await?;
        if review.publish || round == REVISIONS {
            break (body, review);
        }
        notes = Some(review.notes);
        round += 1;
    };

    let report = publish {
        title: plan.title,
        body,
    };
    let editor = Gate::approval(EDITOR).request(json!({ "report": report, "review": review }));
    let answer = flow.ask(editor).await?;
    if !answer.is_approved() {
        let why = answer.reason.unwrap_or_default();
        return Err(Failure::new("not-published", why));
    }
    flow.call(report).await
}

/// Has every part written, again when there are notes. One that takes too
/// long is stopped, and keeps the text it had.
async fn write(
    flow: &Flow,
    plan: &Plan,
    round: usize,
    notes: Option<&str>,
    texts: &mut [Option<String>],
) -> Result<(), Failure> {
    let writers = plan.parts.iter().zip(&*texts).enumerate();
    let writers = writers.map(|(n, (part, before))| {
        let brief = Brief {
            report: plan.title.clone(),
            part: part.clone(),
            before: before.clone(),
            notes: notes.map(Into::into),
        };
        flow.child(WRITER, &brief)
            .named(format!("part-{round}-{n}"))
            .timeout(WRITING)
    });
    let written = at_most(AT_ONCE, writers).await;
    for (text, written) in texts.iter_mut().zip(written) {
        match written {
            Ok(written) => *text = Some(written),
            Err(why) if why.code() == Some("timeout") => {}
            Err(why) => return Err(why),
        }
    }
    Ok(())
}

fn body(plan: &Plan, texts: &[Option<String>]) -> String {
    let parts = plan.parts.iter().zip(texts).map(|(part, text)| {
        let text = text.as_deref().unwrap_or("(not written)");
        format!("## {}\n{text}", part.heading)
    });
    parts.collect::<Vec<_>>().join("\n")
}

/// Publishes a report.
#[tool]
fn publish(title: String, body: String) -> Published {
    println!("{body}");
    let slug = title.to_lowercase().replace(' ', "-");
    Published {
        url: format!("https://example.com/{slug}"),
    }
}

fn planner() -> Workflow {
    let writer = Agent::new(WRITER).system_prompt("Write the part you are briefed on.");
    Workflow::new("team/planner", "1", report)
        .child(writer)
        .tool(publish::tool())
}

/// Answers by what it is asked: the writers are at work at once.
fn model() -> ScriptedBy {
    ScriptedBy::new(|task, said| {
        let shorter = said.contains("shorter");
        if task.starts_with("Plan") {
            let part = |heading, brief| json!({ "heading": heading, "brief": brief });
            let parts = [
                part("History", "How they came to be."),
                part("Today", "What people buy."),
            ];
            say(json!({ "title": "Kettles", "parts": parts }).to_string())
        } else if task.starts_with("Review") {
            say(json!({ "publish": shorter, "notes": "Make it shorter." }).to_string())
        } else if shorter {
            say("A shorter part.")
        } else {
            say("A part that goes on for too long.")
        }
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().inference(model()).build()?;
    let run = runtime.start(&planner(), "kettles").await?;
    let gate = run.gate(EDITOR).await?;
    println!("{}", json!(gate.request)["report"]["body"]);
    run.answer(&gate, GateAnswer::approved()).await?;
    let published: Published = run.output().await?;
    println!("{}", published.url);
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::ports::driven::{
        Inference, InferenceInput, InferenceOutput, PortContext, Turn,
    };
    use corbits_core::testing::{tokio_clock, TestRun};
    use corbits_core::{async_trait, WaitingOn};

    use super::*;

    fn plan() -> String {
        let part = |heading: &str| json!({ "heading": heading, "brief": "..." });
        json!({ "title": "Kettles", "parts": [part("History"), part("Today")] }).to_string()
    }

    fn planned() -> TestRun {
        let mut run = TestRun::start(planner(), "kettles");
        run.model_replies(say(plan()));
        run
    }

    fn reviewed(run: &mut TestRun, publish: bool) {
        let review = json!({ "publish": publish, "notes": "shorter" });
        run.model_replies(say(review.to_string()));
    }

    /// Both parts of a round, with what a writer says.
    fn written(run: &mut TestRun, round: usize, text: &str) {
        run.child_replies(&format!("part-{round}-0"), text);
        assert!(run.asked().is_empty(), "no review of half a report");
        run.child_replies(&format!("part-{round}-1"), text);
    }

    fn asked(run: &TestRun) -> String {
        run.state().gates[0].gate.request.clone().unwrap()["report"]["body"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn a_good_draft_is_published_once_a_person_agrees() {
        let mut run = planned();
        written(&mut run, 0, "good");
        reviewed(&mut run, true);
        assert_eq!(run.report().waiting_on, Some(WaitingOn::Answer));
        assert_eq!(asked(&run), "## History\ngood\n## Today\ngood");
        run.answer(EDITOR, GateAnswer::approved());
        let url = "https://example.com/kettles".to_string();
        run.tool_replies(publish::TOOL, Published { url: url.clone() });
        assert_eq!(run.output(), Ok(Published { url }));
    }

    #[test]
    fn a_person_who_says_no_ends_it() {
        let mut run = planned();
        written(&mut run, 0, "good");
        reviewed(&mut run, true);
        run.answer(EDITOR, GateAnswer::denied("dull"));
        assert!(run.tool_calls().is_empty());
        let why = run.output::<Published>().unwrap_err();
        assert_eq!(why.code(), Some("not-published"));
    }

    #[test]
    fn it_is_revised_three_times_and_no_more() {
        let mut run = planned();
        for round in 0..=3 {
            assert!(run.state().gates.is_empty());
            written(&mut run, round, &format!("round {round}"));
            reviewed(&mut run, false);
        }
        assert_eq!(asked(&run), "## History\nround 3\n## Today\nround 3");
        assert_eq!(run.state().children.len(), 8);
    }

    #[test]
    fn a_part_that_is_late_is_stopped_and_the_earlier_one_kept() {
        let mut run = planned();
        written(&mut run, 0, "first");
        reviewed(&mut run, false);
        run.child_replies("part-1-0", "second");
        run.pass(WRITING);
        let mut children = run.state().children.values();
        let late = children.find(|child| child.step_id.as_deref() == Some("part-1-1"));
        assert!(late.unwrap().cancel_requested);
        assert_eq!(run.asked(), ["inference.complete"]);
        run.child_cancelled("part-1-1");
        reviewed(&mut run, true);
        assert_eq!(asked(&run), "## History\nsecond\n## Today\nfirst");
    }

    #[test]
    fn a_plan_that_is_no_json_is_asked_for_again_and_fails_with_what_was_said() {
        let mut run = TestRun::start(planner(), "kettles");
        for _ in 0..3 {
            run.model_replies(say("Sure! Here is a plan:"));
        }
        let why = run.output::<Published>().unwrap_err();
        assert_eq!(why.code(), Some("unexpected-output"));
        assert!(why.message.contains("Sure!"), "{why}");
    }

    #[tokio::test]
    async fn it_runs_with_agents_that_write() {
        let runtime = LocalRuntime::builder().inference(model()).build().unwrap();
        let run = runtime.start(&planner(), "kettles").await.unwrap();
        let report = run.settled().await.unwrap();
        assert_eq!(run.state().await.unwrap().children.len(), 4);
        assert_eq!(report.gates.len(), 1, "{report:?}");
        run.answer(EDITOR, GateAnswer::approved()).await.unwrap();
        let published: Published = run.output().await.unwrap();
        assert_eq!(published.url, "https://example.com/kettles");
    }

    /// Plans and reviews, and never writes the second part.
    struct Stalls;

    #[async_trait]
    impl Inference for Stalls {
        async fn complete(
            &self,
            input: InferenceInput,
            context: PortContext,
        ) -> Result<InferenceOutput, Failure> {
            let said = input.turns.last().map(Turn::text).unwrap_or_default();
            if said.contains("What people buy.") {
                context.signal.cancelled().await;
            }
            model().complete(input, context).await
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_writer_that_hangs_is_stopped_at_the_deadline() {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        let runtime = LocalRuntime::builder().inference(Stalls).clock(clock);
        let runtime = runtime.build().unwrap();
        let run = runtime.start(&planner(), "kettles").await.unwrap();
        let report = run.settled().await.unwrap();
        assert_eq!(report.gates.len(), 1, "{report:?}");
        let body = report.gates[0].request.as_ref().unwrap()["report"]["body"].to_string();
        assert!(body.contains("(not written)"), "{body}");
    }
}
