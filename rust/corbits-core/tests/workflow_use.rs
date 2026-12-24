//! Workflows a business has, written as its programmer would write them.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::event::{Call, Issued};
use corbits_core::local::LocalRuntimeBuilder;
use corbits_core::testing::{say, tokio_clock, TestRun};
use corbits_core::time::Clock;
use corbits_core::workflow::{at_most, race, try_at_most, Either, Reading, Step, CHANGED};
use corbits_core::{
    json, tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, RunStatus, Shaped, SignalName,
    Stores, WaitingOn, Workflow,
};
use serde::{Deserialize, Serialize};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const MINUTE: Duration = Duration::from_secs(60);

fn down() -> Failure {
    Failure::new("down", "no answer")
}

/// Sends an email.
#[tool]
fn email(to: String, about: String) {
    println!("to {to}: {about}");
}

// --- A monthly subscription: plan changes, a failed card, the end ---

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Shaped)]
#[serde(rename_all = "lowercase")]
enum Plan {
    Basic,
    Team,
}

impl Plan {
    fn cents(self) -> u32 {
        match self {
            Self::Basic => 900,
            Self::Team => 4_900,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Customer {
    id: String,
    plan: Plan,
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Billed {
    months: u32,
    cents: u32,
}

/// Charges the card of a customer for a month.
#[tool]
fn bill(customer: String, month: u32, cents: u32) {
    println!("{customer} pays {cents} for month {month}");
}

const PLAN: SignalName<Plan> = SignalName::new("plan");
const LEAVE: SignalName<String> = SignalName::new("leave");

async fn subscription(flow: Flow, customer: Customer) -> Result<Billed, Failure> {
    let mut plan = customer.plan;
    let mut billed = Billed::default();
    let mut leave = flow.signal(LEAVE);
    loop {
        let month = billed.months + 1;
        let cents = plan.cents();
        if !collect(&flow, &customer.id, month, cents).await? {
            return Ok(billed);
        }
        billed.months = month;
        billed.cents += cents;

        let mut next = flow.sleep(30 * DAY);
        loop {
            tokio::select! {
                biased;
                _why = &mut leave => return Ok(billed),
                new = flow.signal(PLAN) => plan = new?,
                () = &mut next => break,
            }
        }
    }
}

/// Bills a month: a card that fails is tried on days 0, 3, 6 and 9, with a
/// word to the customer each time. Whether it was paid.
async fn collect(flow: &Flow, customer: &str, month: u32, cents: u32) -> Result<bool, Failure> {
    for reminder in 0..4 {
        let customer = customer.to_string();
        let paid = flow
            .call(bill {
                customer: customer.clone(),
                month,
                cents,
            })
            .named(format!("bill-{month}-{reminder}"));
        match paid.await {
            Ok(()) => return Ok(true),
            Err(why) if why.code() == Some("card-declined") => {
                let about = format!("your card was declined, reminder {reminder}");
                flow.call(email {
                    to: customer,
                    about,
                })
                .await?;
                flow.sleep(3 * DAY).await;
            }
            Err(why) => return Err(why),
        }
    }
    Ok(false)
}

fn subscriptions() -> Workflow {
    Workflow::new("shop/subscription", "1", subscription).tools([bill::tool(), email::tool()])
}

fn customer() -> Customer {
    Customer {
        id: "ann".into(),
        plan: Plan::Basic,
    }
}

#[test]
fn a_subscription_bills_what_the_plan_is_at_the_month() {
    let mut run = TestRun::start(subscriptions(), customer());
    run.tool_replies(bill::TOOL, ());
    run.pass(10 * DAY);
    run.signal(PLAN, Plan::Team);
    run.pass(19 * DAY);
    assert!(run.tool_calls().is_empty());
    run.pass(DAY);
    assert_eq!(run.called(bill::TOOL)[0].cents, 4_900);
    // Leaving while a bill is under way counts once it is paid.
    run.signal(LEAVE, "too dear");
    run.tool_replies(bill::TOOL, ());
    let billed = Billed {
        months: 2,
        cents: 5_800,
    };
    assert_eq!(run.output(), Ok(billed));
}

#[test]
fn a_card_that_stays_declined_ends_the_subscription() {
    let mut run = TestRun::start(subscriptions(), customer());
    for _ in 0..4 {
        run.tool_fails(bill::TOOL, Failure::new("card-declined", "no"));
        run.tool_replies(email::TOOL, ());
        run.pass(3 * DAY);
    }
    assert_eq!(run.output(), Ok(Billed::default()));
}

#[test]
fn two_plan_changes_in_a_row_both_count() {
    let mut run = TestRun::start(subscriptions(), customer());
    // Before anybody waits for them.
    run.signal(PLAN, Plan::Team);
    run.signal(PLAN, Plan::Basic);
    run.tool_replies(bill::TOOL, ());
    run.pass(30 * DAY);
    assert_eq!(run.called(bill::TOOL)[0].cents, 900);
}

// --- Onboarding: reminders until the form comes back ---

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Form {
    company: String,
    seats: u32,
}

const FORM: SignalName<Form> = SignalName::new("form");

async fn onboarding(flow: Flow, to: String) -> Result<Form, Failure> {
    let ask = |about: &str| {
        flow.call(email {
            to: to.clone(),
            about: about.into(),
        })
        .retry(3, MINUTE)
    };
    ask("please fill in the form").await?;
    let mut form = flow.signal(FORM);
    for _ in 0..3 {
        match race(&mut form, flow.sleep(2 * DAY)).await {
            Either::Left(form) => return form,
            Either::Right(()) => ask("we still miss your form").await?,
        }
    }
    flow.within(7 * DAY, form).await?
}

fn onboards() -> Workflow {
    Workflow::new("shop/onboarding", "1", onboarding).tool(email::tool())
}

fn form() -> Form {
    Form {
        company: "ACME".into(),
        seats: 3,
    }
}

#[test]
fn a_form_that_comes_back_ends_the_reminders() {
    let mut run = TestRun::start(onboards(), "ann@acme");
    run.tool_replies(email::TOOL, ());
    run.pass(2 * DAY);
    // It comes while a reminder is being sent.
    run.signal(FORM, form());
    run.tool_replies(email::TOOL, ());
    assert_eq!(run.output(), Ok(form()));
}

#[test]
fn a_form_that_never_comes_is_a_timeout() {
    let mut run = TestRun::start(onboards(), "ann@acme");
    for _ in 0..4 {
        run.tool_replies(email::TOOL, ());
        run.pass(2 * DAY);
    }
    run.pass(5 * DAY);
    assert_eq!(run.output::<Form>().unwrap_err().code(), Some("timeout"));
}

// --- A pipeline: fan-out, some of which fails, and a report ---

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Rows {
    table: String,
    rows: u64,
}

#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Loaded {
    rows: u64,
    failed: BTreeMap<String, String>,
    summary: String,
}

/// Extracts a table.
#[tool]
fn extract(table: String) -> Rows {
    Rows { table, rows: 1 }
}

/// Loads what was extracted.
#[tool]
fn load(from: Rows) -> u64 {
    from.rows
}

async fn pipeline(flow: Flow, tables: Vec<String>) -> Result<Loaded, Failure> {
    let one = |table: &String| {
        let extracting = flow
            .call(extract {
                table: table.clone(),
            })
            .named(format!("extract {table}"))
            .retry(2, MINUTE)
            .idempotent();
        let flow = &flow;
        async move {
            let from = extracting.await?;
            let named = format!("load {}", from.table);
            flow.call(load { from }).named(named).await
        }
    };
    let gave = at_most(4, tables.iter().map(one)).await;
    let mut rows = 0;
    let mut failed = BTreeMap::new();
    for (table, gave) in tables.iter().zip(gave) {
        match gave {
            Ok(n) => rows += n,
            Err(why) => _ = failed.insert(table.clone(), why.to_string()),
        }
    }
    if rows == 0 {
        return Err(Failure::new("nothing-loaded", format!("{failed:?}")));
    }
    let about = format!("{rows} rows, failed: {failed:?}");
    let summary = flow.prompt("Sum the night's load up.", about).await?;
    Ok(Loaded {
        rows,
        failed,
        summary,
    })
}

fn pipelines() -> Workflow {
    Workflow::new("data/nightly", "1", pipeline).tools([extract::tool(), load::tool()])
}

#[test]
fn a_table_that_fails_is_in_the_report_and_the_rest_is_loaded() {
    let mut run = TestRun::start(pipelines(), ["users", "orders"]);
    let rows = |table: &str| Rows {
        table: table.into(),
        rows: 7,
    };
    run.tool_replies(extract::TOOL.at("extract users"), rows("users"));
    run.tool_fails(extract::TOOL.at("extract orders"), down());
    run.pass(MINUTE);
    run.tool_replies(load::TOOL, 7_u64);
    run.tool_fails(extract::TOOL, down());
    run.model_replies(say("One table is missing."));
    let failed = BTreeMap::from([("orders".into(), "down: no answer".into())]);
    let loaded = Loaded {
        rows: 7,
        failed,
        summary: "One table is missing.".into(),
    };
    assert_eq!(run.output(), Ok(loaded));
}

// --- An incident: whichever of several comes first ---

const ACK: SignalName<String> = SignalName::new("ack");
const RESOLVED: SignalName<String> = SignalName::new("resolved");

#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Closed {
    by: String,
    notes: Vec<String>,
}

/// Calls whoever is on duty.
#[tool]
fn page(who: String, what: String) {
    println!("{who}: {what}");
}

async fn incident(flow: Flow, what: String) -> Result<Closed, Failure> {
    let mut notes = Vec::new();
    let mut on_duty = ["first", "second", "manager"].into_iter();
    let mut acked = None;
    let mut resolved = flow.signal(RESOLVED);
    let mut message = flow.message();
    loop {
        if acked.is_none() {
            let Some(who) = on_duty.next() else {
                return Err(Failure::new("nobody", "nobody took the incident"));
            };
            let page = page {
                who: who.into(),
                what: what.clone(),
            };
            flow.call(page).retry(3, MINUTE).await?;
        }
        let mut escalation = flow.sleep(15 * MINUTE);
        loop {
            tokio::select! {
                biased;
                by = &mut resolved => return Ok(Closed { by: by?, notes }),
                by = flow.signal(ACK), if acked.is_none() => acked = Some(by?),
                note = &mut message => {
                    notes.push(note?);
                    message = flow.message();
                }
                () = &mut escalation, if acked.is_none() => break,
            }
        }
    }
}

fn incidents() -> Workflow {
    Workflow::new("ops/incident", "1", incident).tool(page::tool())
}

#[test]
fn an_incident_goes_up_until_someone_takes_it() {
    let mut run = TestRun::start(incidents(), "the shop is down");
    run.tool_replies(page::TOOL, ());
    run.send("the database, I think");
    run.pass(15 * MINUTE);
    assert_eq!(run.called(page::TOOL)[0].who, "second");
    run.tool_replies(page::TOOL, ());
    run.signal(ACK, "bob");
    run.pass(DAY);
    assert!(run.tool_calls().is_empty());
    run.send("a full disk");
    run.signal(RESOLVED, "bob");
    let closed = Closed {
        by: "bob".into(),
        notes: vec!["the database, I think".into(), "a full disk".into()],
    };
    assert_eq!(run.output(), Ok(closed));
}

// --- A negotiation: a person, a model, and as long as it takes ---

/// What we do next.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
#[serde(tag = "choice", rename_all = "lowercase")]
enum Next {
    Offer {
        cents: u32,
        /// What to tell them.
        say: String,
    },
    /// Take what they offered.
    Accept {
        cents: u32,
    },
    Leave,
}

/// Says something to the person.
#[tool]
fn tell(text: String) {
    println!("{text}");
}

const PATIENCE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

async fn negotiation(flow: Flow, floor: u32) -> Result<u32, Failure> {
    let mut talk = Vec::new();
    loop {
        let said = flow.within(PATIENCE, flow.message()).await??;
        talk.push(format!("them: {said}"));
        let instructions = format!("Sell for no less than {floor} cents.");
        match flow.prompt(instructions, talk.join("\n")).read().await? {
            Next::Accept { cents } if cents >= floor => return Ok(cents),
            Next::Accept { cents } => talk.push(format!("(no deal at {cents})")),
            Next::Leave => return Err(Failure::new("no-deal", "they went too low")),
            Next::Offer { cents, say } => {
                let text = format!("{say} ({} cents)", cents.max(floor));
                talk.push(format!("us: {text}"));
                flow.call(tell { text }).await?;
            }
        }
    }
}

fn negotiations() -> Workflow {
    Workflow::new("sales/negotiation", "1", negotiation).tool(tell::tool())
}

#[test]
fn a_negotiation_goes_on_for_as_long_as_it_takes() {
    let mut run = TestRun::start(negotiations(), 500);
    for cents in (500..=900).rev().step_by(10) {
        run.send("less?");
        run.pass(MINUTE);
        let offer = json!({ "choice": "offer", "cents": cents, "say": "well" });
        run.model_replies(say(offer.to_string()));
        run.tool_replies(tell::TOOL, ());
    }
    run.send("fine");
    run.model_replies(say("```json\n{\"choice\":\"accept\",\"cents\":500}\n```"));
    assert_eq!(run.output(), Ok(500));
}

#[test]
fn a_model_that_leaves_a_field_out_is_told_which() {
    let mut run = TestRun::start(negotiations(), 500);
    run.send("less?");
    run.model_replies(r#"{ "choice": "offer", "say": "well" }"#);
    assert!(instructions(&run).contains("missing field `cents`"));
    run.model_replies(r#"{ "choice": "leave" }"#);
    assert_eq!(run.output::<u32>().unwrap_err().code(), Some("no-deal"));
}

#[test]
fn a_person_who_falls_silent_ends_it() {
    let mut run = TestRun::start(negotiations(), 500);
    run.pass(PATIENCE);
    assert_eq!(run.output::<u32>().unwrap_err().code(), Some("timeout"));
}

// --- What does not fit ---

/// The system prompt of what the model is asked now.
fn instructions(run: &TestRun) -> String {
    let asked = run.state().in_flight.iter();
    let mut asked = asked.filter_map(|intent| match &intent.intent().call {
        Call::Kernel(Issued::InferenceComplete(asked)) => asked.options.clone()?.system_prompt,
        _ => None,
    });
    asked.next().expect("a model is asked")
}

async fn read_form(flow: Flow, tries: Option<u32>) -> Result<Form, Failure> {
    let form = flow.prompt("Read the form.", "ACME, three").read();
    match tries {
        Some(tries) => form.retry(tries, MINUTE).await,
        None => form.await,
    }
}

#[test]
fn a_model_whose_reply_does_not_fit_is_told_and_asked_again() {
    let mut run = TestRun::start(Workflow::new("t", "1", read_form), None::<u32>);
    assert!(!instructions(&run).contains("refused"));
    run.model_replies("Here you are: ACME, three seats.");
    assert!(instructions(&run).contains("refused: the output of step prompt: invalid type"));
    run.model_replies(r#"{ "company": "ACME", "seats": "three" }"#);
    // It is told of the last reply alone.
    let told = instructions(&run);
    assert!(told.contains("prompt-2: seats: invalid type") && !told.contains("Here you are"));
    run.model_replies(r#"{ "company": "ACME", "seats": 3 }"#);
    assert_eq!(run.output(), Ok(form()));
}

#[test]
fn a_model_that_never_fits_fails_after_as_many_tries_as_it_has() {
    for (tries, asked) in [(None, 3), (Some(1), 1), (Some(5), 5)] {
        let mut run = TestRun::start(Workflow::new("t", "1", read_form), tries);
        for _ in 0..asked {
            run.model_replies("no idea ".repeat(1_000));
        }
        let why = run.output::<Form>().unwrap_err();
        assert_eq!(why.code(), Some("unexpected-output"));
        // The reply is in the log, and not once more in the failure.
        assert!(why.message.len() < 400, "{why}");
    }
}

#[test]
fn a_value_that_does_not_fit_names_its_step_and_the_place_in_it() {
    let mut run = TestRun::start(onboards(), "ann@acme");
    run.tool_replies(email::TOOL, ());
    run.signal("form", json!({ "company": "ACME", "seats": "three" }));
    let why = run.output::<Form>().unwrap_err().to_string();
    let said = "unexpected-output: the output of step form: seats: invalid type: string \"three\"";
    assert!(why.starts_with(said), "{why}");
}

// --- What a runtime was not given ---

async fn failure_of(workflow: &Workflow) -> Failure {
    let runtime = LocalRuntime::builder().build().unwrap();
    let report = runtime.run(workflow, "ann").await.unwrap();
    report.error.expect("the run failed")
}

#[tokio::test(start_paused = true)]
async fn a_prompt_without_a_model_says_how_to_give_one() {
    async fn greet(flow: Flow, who: String) -> Result<String, Failure> {
        flow.prompt("Greet them.", who).await
    }
    let why = failure_of(&Workflow::new("t", "1", greet)).await;
    assert!(why.message.contains("`.inference(..)`"), "{why}");
}

#[tokio::test(start_paused = true)]
async fn a_tool_nobody_was_given_says_how_to_give_it() {
    async fn mails(flow: Flow, to: String) -> Result<(), Failure> {
        let about = "hello".into();
        flow.call(email { to, about }).await
    }
    let why = failure_of(&Workflow::new("t", "1", mails)).await;
    assert_eq!(why.code(), Some("not-found"));
    let says = |what| why.message.contains(what);
    assert!(says("unknown tool: email") && says("`.tool(..)`"), "{why}");
}

#[test]
fn a_json_error_fails_a_workflow_with_a_code_of_its_own() {
    async fn import(flow: Flow, (): ()) -> Result<Vec<u32>, Failure> {
        Ok(serde_json::from_str(&flow.message().await?)?)
    }
    let mut run = TestRun::start(Workflow::new("t", "1", import), ());
    run.send("[1, two]");
    let why = run.output::<Vec<u32>>().unwrap_err();
    assert_eq!(why.code(), Some("invalid-json"));
    assert!(why.message.contains("line 1 column"), "{why}");
}

// --- Helpers of one's own ---

/// What a program wraps a flow in.
struct Desk<'a> {
    flow: &'a Flow,
    team: String,
    sent: Mutex<Vec<String>>,
}

impl Desk<'_> {
    fn mail(&self, about: &str) -> Step<()> {
        let (to, about) = (self.team.clone(), about.to_string());
        self.flow.call(email { to, about }).retry(3, MINUTE)
    }

    async fn note(&self, about: &str) -> Result<usize, Failure> {
        self.mail(about).await?;
        // Borrowed, and held over an await.
        self.sent.lock().unwrap().push(about.into());
        self.flow.sleep(MINUTE).await;
        Ok(self.sent.lock().unwrap().len())
    }
}

#[test]
fn helpers_borrow_the_flow_and_what_they_share() {
    async fn notes(flow: Flow, about: Vec<String>) -> Result<usize, Failure> {
        let desk = Desk {
            flow: &flow,
            team: "ops".into(),
            sent: Mutex::default(),
        };
        for about in &about {
            desk.note(about).await?;
        }
        let at_once = try_at_most(2, about.iter().map(|about| desk.note(about))).await?;
        Ok(at_once.into_iter().max().unwrap_or_default())
    }
    let notes = Workflow::new("t", "1", notes).tool(email::tool());
    let mut run = TestRun::start(notes, ["a", "b"]);
    for _ in 0..2 {
        run.tool_replies(email::TOOL, ());
        run.pass(MINUTE);
    }
    run.tool_replies(email::TOOL, ());
    run.tool_replies(email::TOOL, ());
    run.pass(MINUTE);
    assert_eq!(run.output(), Ok(4));
}

// --- Code that changed ---

async fn first_code(flow: Flow, to: String) -> Result<u32, Failure> {
    let about = "welcome".into();
    flow.call(email { to, about }).await?;
    flow.sleep(DAY).await;
    Ok(1)
}

async fn next_code(flow: Flow, to: String) -> Result<u32, Failure> {
    let about = "a warm welcome".into();
    flow.call(email { to, about }).await?;
    flow.sleep(DAY).await;
    Ok(2)
}

/// What outlives a process: the stores, and the time they go by.
struct Machine(Stores, Clock);

impl Machine {
    fn new() -> Self {
        let clock = tokio_clock("2026-03-02T09:00:00Z");
        Self(Stores::in_memory_at(&clock), clock)
    }

    /// The runtime of another process on it.
    fn process(&self) -> LocalRuntimeBuilder {
        let builder = LocalRuntime::builder().clock(self.1.clone());
        builder.stores(self.0.clone())
    }
}

/// A run of `first_code`, asleep, whose process went, taken up by one in
/// which the code changed and the version did not.
async fn forgot_the_version(told: &Arc<Mutex<Vec<String>>>) -> (Machine, LocalRuntime) {
    let welcome = Workflow::new("t", "1", first_code).tool(email::tool());
    let machine = Machine::new();
    let first = machine.process().build().unwrap();
    let run = first.start(&welcome, "ann").run_id("r").await.unwrap();
    tokio::time::sleep(MINUTE).await;
    let asleep = run.report().await.unwrap().waiting_on;
    assert_eq!(asleep, Some(WaitingOn::Timer));
    first.shutdown().await;

    let told = told.clone();
    let changed = machine
        .process()
        .director(Workflow::new("t", "1", next_code).tool(email::tool()))
        .on_problem(move |_, why| told.lock().unwrap().push(why.to_string()))
        .build()
        .unwrap();
    (machine, changed)
}

#[tokio::test(start_paused = true)]
async fn a_forgotten_version_parks_the_run_and_the_old_code_beside_the_new_frees_it() {
    let (machine, changed) = forgot_the_version(&Arc::default()).await;
    let parked = changed.open("r").await.unwrap().settled().await.unwrap();
    assert_eq!(parked.waiting_on, Some(WaitingOn::Answer));
    let gate = serde_json::to_string(&parked.gates[0]).unwrap();
    assert!(gate.contains(CHANGED) && gate.contains(r#""why":"asks","step":"email""#));
    changed.shutdown().await;

    let mended = machine
        .process()
        .director(Workflow::new("t", "2", next_code).tool(email::tool()))
        .previous(Workflow::new("t", "1", first_code).tool(email::tool()))
        .build()
        .unwrap();
    let run = mended.open("r").await.unwrap();
    run.answer(&parked.gates[0], GateAnswer::approved())
        .await
        .unwrap();
    assert_eq!(run.output::<u32>().await.unwrap(), 1);
}

/// As the words at the gate say, where the version was raised.
#[tokio::test(start_paused = true)]
async fn the_version_a_run_began_with_frees_it_deployed_alone() {
    let machine = Machine::new();
    let of = |version: &str| match version {
        "1" => Workflow::new("t", "1", first_code).tool(email::tool()),
        _ => Workflow::new("t", version, next_code).tool(email::tool()),
    };
    let first = machine.process().build().unwrap();
    let run = first.start(&of("1"), "ann").run_id("r").await.unwrap();
    tokio::time::sleep(MINUTE).await;
    assert_eq!(
        run.report().await.unwrap().waiting_on,
        Some(WaitingOn::Timer)
    );
    first.shutdown().await;

    let raised = machine.process().director(of("2")).build().unwrap();
    let parked = raised.open("r").await.unwrap().settled().await.unwrap();
    assert_eq!(parked.waiting_on, Some(WaitingOn::Answer));
    raised.shutdown().await;

    let alone = machine.process().director(of("1")).build().unwrap();
    let run = alone.open("r").await.unwrap();
    run.answer(&parked.gates[0], GateAnswer::approved())
        .await
        .unwrap();
    assert_eq!(run.output::<u32>().await.unwrap(), 1);
}

// --- What once was wrong ---

#[tokio::test(start_paused = true)]
async fn a_wait_for_a_message_with_a_deadline_is_settled() {
    let runtime = Machine::new().process().build().unwrap();
    let run = runtime.start(&negotiations(), 500).await.unwrap();
    let settled = tokio::time::timeout(DAY, run.settled()).await;
    let report = settled.expect("settled while it waits for a message");
    assert_eq!(report.unwrap().status, RunStatus::Running);
}

#[tokio::test(start_paused = true)]
async fn a_parked_run_says_how_to_free_it() {
    let (_machine, changed) = forgot_the_version(&Arc::default()).await;
    let parked = changed.open("r").await.unwrap().settled().await.unwrap();
    let gate = serde_json::to_string(&parked.gates[0]).unwrap();
    let says = gate.contains("version") && gate.contains("previous");
    assert!(says, "the gate says what to do: {gate}");
}

#[tokio::test(start_paused = true)]
async fn a_parked_run_is_told_of() {
    let told = Arc::default();
    let (_machine, changed) = forgot_the_version(&told).await;
    let run = changed.open("r").await.unwrap();
    run.settled().await.unwrap();
    // What comes for a parked run is kept, and is no other problem.
    run.send("anyone?").await.unwrap();
    run.settled().await.unwrap();
    let told = told.lock().unwrap();
    assert_eq!(told.len(), 1, "somebody is told, once: {told:?}");
    let says = |what| told[0].contains(what);
    assert!(
        says("something else at step email") && says(".previous(..)"),
        "{told:?}"
    );
}

#[test]
fn what_is_owed_is_read_from_the_log_whatever_the_code_now_is() {
    async fn before(flow: Flow, (): ()) -> Result<String, Failure> {
        let mail = |about: &str| {
            let (to, about) = ("ann".into(), about.into());
            flow.call(email { to, about })
        };
        mail("booked").undo(|_| mail("cancelled")).await?;
        flow.message().await
    }
    async fn after(flow: Flow, (): ()) -> Result<String, Failure> {
        flow.message().await
    }
    let before = Workflow::new("t", "1", before).tool(email::tool());
    let mut run = TestRun::start(before, ());
    run.tool_replies(email::TOOL, ());
    // Code that lost the step does not fit, and is not asked what is owed.
    let after = Workflow::new("t", "1", after);
    let misfit = after.fits(run.state()).unwrap_err();
    assert!(misfit.to_string().contains("step email"), "{misfit}");
    run.cancel("enough");
    assert_eq!(Reading::of(run.events()).unwrap().owed, ["email"]);
}

// --- Going on without a step ---

#[test]
fn a_step_that_took_too_long_is_undone_by_its_handle_and_only_once() {
    async fn told(flow: Flow, (): ()) -> Result<(), Failure> {
        let mail = |to: &str| {
            let (to, about) = (to.into(), "the news".into());
            flow.call(email { to, about })
        };
        let mut first = mail("ann").undo(|_| mail("ann, never mind")).named("ann");
        let handle = first.handle();
        assert_eq!(handle.id(), None);
        assert!(flow.within(MINUTE, first).await.is_err());
        assert_eq!(handle.id().as_deref(), Some("ann"));
        flow.undo(&handle).await?;
        flow.undo(&handle).await?;
        mail("ben").named("ben").await?;
        Err(Failure::new("over", "as it is to"))
    }
    let mut run = TestRun::start(Workflow::new("t", "1", told).tool(email::tool()), ());
    run.pass(MINUTE);
    // Its undo waits until the call is over.
    run.tool_replies(email::TOOL.at("ann-1"), ());
    run.tool_replies(email::TOOL.at("undo-ann-1"), ());
    run.tool_replies(email::TOOL.at("ben-1"), ());
    let why = run.output::<()>().unwrap_err();
    assert_eq!(why.code(), Some("over"), "{why}");
}

#[test]
fn a_step_still_awaited_or_with_no_undo_is_not_undone() {
    async fn hasty(flow: Flow, has_undo: bool) -> Result<(), Failure> {
        let mail = || {
            let (to, about) = ("ann".into(), "the news".into());
            flow.call(email { to, about })
        };
        let mut step = if has_undo {
            mail().undo(|_| mail())
        } else {
            mail()
        };
        let handle = step.handle();
        if has_undo {
            let undone = async {
                flow.sleep(MINUTE).await;
                flow.undo(&handle).await.map(drop)
            };
            return tokio::try_join!(step, undone).map(drop);
        }
        step.await?;
        flow.undo(&handle).await.map(drop)
    }
    for has_undo in [true, false] {
        let hasty = Workflow::new("t", "1", hasty).tool(email::tool());
        let mut run = TestRun::start(hasty, has_undo);
        if has_undo {
            run.pass(MINUTE);
        }
        run.tool_replies(email::TOOL, ());
        if has_undo {
            run.tool_replies(email::TOOL, ());
        }
        assert_eq!(run.output::<()>().unwrap_err().code(), Some("threw"));
    }
}

#[test]
fn the_wait_for_another_try_grows_no_longer_than_it_is_told_to() {
    async fn patient(flow: Flow, (): ()) -> Result<(), Failure> {
        let (to, about) = ("ann".into(), "the news".into());
        let mail = flow.call(email { to, about });
        mail.retry(5, MINUTE).longest(3 * MINUTE).await
    }
    let mut run = TestRun::start(Workflow::new("t", "1", patient).tool(email::tool()), ());
    for minutes in [1, 2, 3, 3] {
        run.tool_fails(email::TOOL, Failure::new("down", "no answer"));
        run.pass(minutes * MINUTE - Duration::from_secs(1));
        assert!(run.tool_calls().is_empty(), "{minutes}");
        run.pass(Duration::from_secs(1));
    }
    run.tool_replies(email::TOOL, ());
    assert_eq!(run.output(), Ok(()));
}

/// What a shop says of a sale: sold out for good, or busy twice.
#[tool]
fn sell(item: String, #[with] tries: Arc<Mutex<u32>>) -> Result<String, Failure> {
    let mut tries = tries.lock().unwrap();
    *tries += 1;
    match item.as_str() {
        "lamp" => Err(Failure::new("sold-out", "none left").with_retryable(false)),
        _ if *tries < 3 => Err(Failure::new("busy", "later").with_retry_after(MINUTE)),
        _ => Ok(format!("sold {item}")),
    }
}

#[tokio::test(start_paused = true)]
async fn a_retry_heeds_what_a_tool_says_of_another_try() {
    async fn shop(flow: Flow, item: String) -> Result<String, Failure> {
        let sale = flow.call(sell { item });
        sale.retry(5, Duration::from_secs(1)).await
    }
    let tries = Arc::new(Mutex::new(0));
    let shop = Workflow::new("t", "1", shop).tool(sell::tool(tries.clone()));
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let runtime = LocalRuntime::builder().clock(clock).build().unwrap();

    let run = runtime.start(&shop, "lamp").await.unwrap();
    let error = run.ended().await.unwrap().error.unwrap();
    assert_eq!(
        (error.code(), error.retryable),
        (Some("sold-out"), Some(false))
    );
    assert_eq!(*tries.lock().unwrap(), 1, "it is not called again");

    *tries.lock().unwrap() = 0;
    let begun = tokio::time::Instant::now();
    let run = runtime.start(&shop, "chair").await.unwrap();
    assert_eq!(run.ended().await.unwrap().output, Some(json!("sold chair")));
    assert!(begun.elapsed() >= 2 * MINUTE, "{:?}", begun.elapsed());
}

/// Its steps are awaited in the function alone.
#[tokio::test]
async fn a_step_awaited_in_a_task_of_its_own_says_so() {
    async fn spawns(flow: Flow, (): ()) -> Result<(), Failure> {
        let task = tokio::spawn(async move { flow.message().await });
        task.await.unwrap().map(drop)
    }
    let run = TestRun::start(Workflow::new("t", "1", spawns), ());
    assert_eq!(run.output::<()>().unwrap_err().code(), Some("not-a-step"));
}

#[tokio::test(start_paused = true)]
async fn an_answer_to_a_gate_that_is_not_open_is_told_which_are() {
    async fn asks(flow: Flow, (): ()) -> Result<(), Failure> {
        flow.ask(Gate::approval("manager")).await.map(drop)
    }
    let runtime = LocalRuntime::builder().build().unwrap();
    let run = runtime.start(&Workflow::new("t", "1", asks), ()).await;
    let run = run.unwrap();
    run.settled().await.unwrap();
    let answered = run.answer("manger", GateAnswer::approved()).await;
    let why = answered.unwrap_err();
    assert_eq!(why.code(), Some("not-found"));
    let said = why.to_string();
    assert!(said.contains("no open gate manger"), "{said}");
    assert!(said.ends_with(": it asks manager"), "{said}");
}
