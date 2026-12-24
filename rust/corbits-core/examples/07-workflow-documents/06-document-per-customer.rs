//! A document for each customer, its steps made in a loop from what the
//! customer has set, and then one that was stored, changed.
//! `cargo run --example document-per-customer`

use std::time::Duration;

use corbits_core::document::{
    call, map, object, race, run, tool, wait, DocumentBuilder, InvalidDocument, Later, StepRef,
};
use corbits_core::{tool, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const SECOND: Duration = Duration::from_secs(1);

/// What the database holds of a customer.
struct Settings {
    customer: String,
    regions: Vec<String>,
    /// The agents that look at the plan. The first to answer decides.
    reviewers: Vec<String>,
    patience: Duration,
}

/// What a run is started with. `Serialize` is for a program that starts one:
/// rustc warns of fields that only a document reads.
#[derive(Serialize, Deserialize, Shaped)]
struct Request {
    plan: String,
    seats: Vec<String>,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Bucket {
    url: String,
}

/// Makes a customer's bucket in a region.
#[tool]
fn make_bucket(customer: String, region: String, plan: String) -> Bucket {
    let url = format!("{region}/{customer}/{plan}");
    Bucket { url }
}

/// Invites a person.
#[tool]
fn invite(input: String) -> String {
    format!("invited {input}")
}

/// Sends a mail.
#[tool]
fn mail(text: String) -> String {
    text
}

fn onboarding(of: &Settings) -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new(format!("onboard/{}", of.customer));
    let request: Later<Request> = doc.input();

    // No bucket reads another, so all are made at once.
    let mut buckets = object();
    for region in &of.regions {
        let bucket = call!(make_bucket {
            customer: of.customer,
            region: region,
            plan: request.plan,
        });
        let bucket = doc.add(format!("bucket-{region}"), bucket.retry(3, SECOND));
        buckets = buckets.with(region, &bucket.url);
    }

    let mut review = race().racer("nobody", wait(of.patience));
    for name in &of.reviewers {
        review = review.racer(name, run(name));
    }
    let review = doc.add("review", review.input(&request.plan));

    // An invitation for each seat, four at a time, of which one may fail.
    let seats = map(tool(invite::TOOL)).input(&request.seats);
    let seats = seats.concurrency(4).tolerate(1).after(&review);
    let invited = doc.add("invited", seats);

    doc.output(
        object()
            .with("buckets", buckets)
            .with("invited", &invited)
            .with("reviewed", &review.winner),
    );
    doc.build()
}

/// The stored document with a mail at its end, and more patience with a
/// bucket. All that is not said again stays.
fn with_a_mail(stored: &WorkflowDocument) -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::from(stored);
    // Rust cannot know what a stored step gives: this is your word for it.
    let bucket: StepRef<Bucket> = doc.step("bucket-eu");

    doc.change("bucket-eu", |step| step.retry(5, 60 * SECOND));
    doc.add("mail", call!(mail { text: bucket.url }).after("invited"));
    doc.build()
}

fn acme() -> Settings {
    Settings {
        customer: "acme".into(),
        regions: vec!["eu".into(), "us".into()],
        reviewers: vec!["sales".into(), "legal".into()],
        patience: 60 * SECOND,
    }
}

fn main() -> Result<(), InvalidDocument> {
    let stored = onboarding(&acme())?;
    let steps: Vec<&str> = stored.steps().map(|(id, _)| id).collect();
    println!("{steps:?}"); // ["bucket-eu", "bucket-us", "review", "invited"]

    // The whole is JSON, to be stored: this is one step of it.
    println!("{}", stored.as_json()["steps"]["invited"]);
    // {"map":{"tool":"invite"},"input":{"from":"input.seats"},"concurrency":4,"tolerate":1,"after":["review"]}

    let changes = stored.changes(&with_a_mail(&stored)?);
    let changes: Vec<String> = changes.iter().map(ToString::to_string).collect();
    println!("{}", changes.join("\n"));
    // step bucket-eu changed: retry
    // step mail added
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::json;

    use super::*;

    #[test]
    fn its_steps_are_what_the_customer_has_set() {
        let made = onboarding(&acme()).unwrap();
        let ids: Vec<&str> = made.steps().map(|(id, _)| id).collect();
        assert_eq!(ids, ["bucket-eu", "bucket-us", "review", "invited"]);

        let made = made.as_json();
        let race = json!({
            "nobody": { "wait": { "forMs": 60_000 } },
            "sales": { "run": "sales" },
            "legal": { "run": "legal" },
        });
        assert_eq!(made["steps"]["review"]["race"], race);
        let invited = json!({
            "map": { "tool": "invite" },
            "input": { "from": "input.seats" },
            "after": ["review"],
            "concurrency": 4,
            "tolerate": 1,
        });
        assert_eq!(made["steps"]["invited"], invited);
        let buckets = json!({ "object": {
            "eu": { "from": "steps.bucket-eu.output.url" },
            "us": { "from": "steps.bucket-us.output.url" },
        } });
        assert_eq!(made["output"]["object"]["buckets"], buckets);
    }

    #[test]
    fn a_change_leaves_the_rest_as_it_was() {
        let stored = onboarding(&acme()).unwrap();
        let changed = with_a_mail(&stored).unwrap();
        let told = stored.changes(&changed);
        let told: Vec<String> = told.iter().map(ToString::to_string).collect();
        assert_eq!(told, ["step bucket-eu changed: retry", "step mail added"]);
    }
}
