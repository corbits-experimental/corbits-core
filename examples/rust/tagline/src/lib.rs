// The function of examples/06-workflow-code/01-a-function-in-rust.ts, the
// compute of examples/03-workflow-steps/04-a-compute-step.ts, and a loop's
// `while` and `carry`, which the SDK's fuel tests call. Each answers as the
// TypeScript arrow that says it does.
use serde::{Deserialize, Serialize};

// Fields in the order the arrow writes them, so the JSON is the same.
#[derive(Serialize)]
struct Measured {
    tagline: String,
    words: usize,
}

fn measure(tagline: String) -> Result<Measured, String> {
    let words = tagline.split_whitespace().count();
    Ok(Measured { tagline, words })
}

// What a loop's `while` and `carry` are asked with.
#[derive(Deserialize)]
struct Round {
    output: String,
}

fn too_long(round: Round) -> Result<bool, String> {
    Ok(round.output.split(' ').count() > 3)
}

fn trimmed(round: Round) -> Result<String, String> {
    Ok(round.output.trim().to_string())
}

corbits_fn::export!(measure, too_long, trimmed);
