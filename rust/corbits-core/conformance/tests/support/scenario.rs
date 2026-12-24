//! The executor scenarios of the conformance corpus: each one's world is
//! run by the library's testee, and judged here.

use corbits_core_conformance::{matches, observe, ScenarioAnswer};
use serde::Deserialize;
use serde_json::{json, Value};

/// Every scenario, by its id.
pub fn scenarios() -> Vec<(String, Value)> {
    let mut scenarios: Vec<(String, Value)> = std::fs::read_dir(super::conformance("scenarios"))
        .expect("the scenarios are in the repository")
        .map(|entry| {
            let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            let scenario: Value = serde_json::from_str(&text).unwrap();
            (scenario["id"].as_str().unwrap().to_string(), scenario)
        })
        .collect();
    scenarios.sort_by(|(a, _), (b, _)| a.cmp(b));
    scenarios
}

/// What a scenario expects besides its results: a part this does not judge
/// is an error, not a pass.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Expect {
    log: Option<Value>,
    releases: Option<Value>,
    inbox: Option<Value>,
    order: Option<Value>,
    calls: Option<Vec<Value>>,
}

/// What a testee is given of a scenario: not its rule, nor what it expects.
fn world(scenario: &Value) -> Value {
    let mut world = scenario.clone();
    let fields = world.as_object_mut().unwrap();
    for key in ["id", "rule", "rules", "section", "expect"] {
        fields.shift_remove(key);
    }
    for step in fields["steps"].as_array_mut().unwrap() {
        step.as_object_mut().unwrap().shift_remove("result");
    }
    world
}

/// Whether each expected call is a call of its own, the fields it names
/// exactly as it has them.
fn has_calls(calls: &[Value], expected: &[Value]) -> bool {
    let mut left: Vec<&Value> = calls.iter().collect();
    let found = |want: &Value| {
        let fields = want.as_object().unwrap();
        let same =
            |call: &&Value| (fields.iter()).all(|(key, value)| matches(&call[key], value, false));
        let at = left.iter().position(same);
        at.map(|at| left.remove(at)).is_some()
    };
    calls.len() == expected.len() && expected.iter().all(found)
}

/// Whether the world's order is as expected, in the patterns of the
/// corpus's matcher that a scenario's order uses.
fn in_order(order: &[String], expected: &Value) -> bool {
    let held = |item: &Value| order.iter().any(|made| item == made);
    match expected
        .as_object()
        .and_then(|pattern| pattern.iter().next())
    {
        Some((key, item)) if key == "$contains" => held(item),
        Some((key, inner)) if key == "$not" => !in_order(order, inner),
        Some((key, items)) if key == "$subsequence" => {
            let mut left = order.iter();
            let mut items = items.as_array().unwrap().iter();
            items.all(|item| left.any(|made| item == made))
        }
        _ => json!(order) == *expected,
    }
}

/// Runs a scenario, and says each way what happened is not what it expects.
pub async fn run(scenario: &Value) -> Result<ScenarioAnswer, String> {
    let answer = observe(world(scenario)).await?;
    let expect = serde_json::from_value(scenario["expect"].clone());
    let expect: Expect = expect.map_err(|error| format!("expect: {error}"))?;
    let results = scenario["steps"].as_array().unwrap().iter();
    let results = results.filter(|step| step.get("run").is_some());
    let results: Value = results.map(|step| step["result"].clone()).collect();
    let mut problems = answer.problems.clone();
    let parts = [
        ("results", json!(answer.results), Some(&results)),
        ("log", json!(answer.log), expect.log.as_ref()),
        ("releases", json!(answer.releases), expect.releases.as_ref()),
        ("inbox", json!(answer.inbox), expect.inbox.as_ref()),
    ];
    for (part, got, expected) in parts {
        if let Some(expected) = expected.filter(|expected| !matches(&got, expected, false)) {
            problems.push(format!("{part}: expected {expected}, got {got}"));
        }
    }
    if let Some(order) = expect.order.filter(|order| !in_order(&answer.order, order)) {
        problems.push(format!("order: expected {order}, got {:?}", answer.order));
    }
    if let Some(expected) = expect.calls {
        if !has_calls(&answer.calls, &expected) {
            problems.push(format!("calls: got {}", json!(answer.calls)));
        }
    }
    if problems.is_empty() {
        Ok(answer)
    } else {
        Err(problems.join("; "))
    }
}
