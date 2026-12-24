//! Every run runs a `Director`: a name, a version, and `decide`, a pure
//! function from the run's state and what just happened to commands. `Agent`,
//! `Workflow` and `DirectorFn` only make one. Implement it for a type whose
//! runs depend on what it carries, here how long a tagline may be. While the
//! model's is longer, it is asked to shorten it. A `Draft` reads the cause and
//! writes the commands. `cargo run --example a-director-of-your-own`

use corbits_core::event::port::InferenceIssued;
use corbits_core::event::shapes::Turn;
use corbits_core::testing::Scripted;
use corbits_core::{Cause, Command, Director, DirectorError, Draft, LocalRuntime, On, RunState};

#[derive(Clone)]
struct Tagline {
    words: usize,
    /// Its version. A run goes on under the one it began with, so what
    /// `decide` depends on is part of it.
    hash: String,
}

impl Tagline {
    fn new(words: usize) -> Self {
        let hash = format!("tagline-1-of-{words}");
        Self { words, hash }
    }
}

impl Director for Tagline {
    fn director_ref(&self) -> &'static str {
        "tagline"
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    // So a runtime with no model refuses the run at once.
    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause);
        match run.on() {
            On::Started => {
                let product: String = run.input()?;
                ask(&mut run, format!("Write a tagline for {product}."));
            }
            On::ModelReply(reply) => {
                let tagline = reply?.turn.text();
                let words = self.words;
                if tagline.split(' ').count() <= words {
                    run.complete(tagline);
                } else {
                    ask(&mut run, format!("Shorten to {words} words: {tagline}"));
                }
            }
            _ => {}
        }
        run.finish()
    }
}

/// Asks the model this alone: the run keeps no conversation.
fn ask(run: &mut Draft<'_>, prompt: String) {
    let source = "default".into();
    let mut asked = InferenceIssued::new(source, Vec::new());
    asked.turns = Some(vec![Turn::user(prompt, run.now().clone())]);
    run.infer(asked);
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new([
        "Bread baked fresh every single morning.",
        "Fresh bread, every morning.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&Tagline::new(4), "a bakery").await?;
    let tagline: String = run.output().await?;
    println!("{tagline}"); // Fresh bread, every morning.

    // No turn is in the log, only the two calls and what they cost.
    let events = run.events().await?;
    let kinds: Vec<_> = events.iter().map(|event| event.kind()).collect();
    println!("{}", kinds.join("\n"));
    // run.started
    // director.resolved
    // intent.inference.complete
    // outcome.inference.complete
    // intent.inference.complete
    // usage.recorded
    // outcome.inference.complete
    // usage.recorded
    // run.completed
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    #[test]
    fn a_tagline_that_fits_is_taken_as_it_is() {
        let mut run = TestRun::start(Tagline::new(3), "a kettle");
        run.model_replies("Boils in seconds.");
        assert_eq!(run.output(), Ok("Boils in seconds.".to_string()));
    }
}
