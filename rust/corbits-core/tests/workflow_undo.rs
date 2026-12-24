//! An undo as a closure of what its step gave, a gate read in one line, and
//! what is said of a step that would do nothing.

use std::collections::BTreeMap;
use std::future::{ready, Future, Ready};
use std::time::Duration;

use corbits_core::event::Event;
use corbits_core::testing::TestRun;
use corbits_core::workflow::{
    at_most, first, race, try_at_most, Either, Given, Reading, Step, DENIED,
};
use corbits_core::{json, tool, DirectorName, Failure, Flow, Gate, GateAnswer, Shaped, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const SECOND: Duration = Duration::from_secs(1);
const MINUTE: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Seat {
    code: String,
}

/// Books a seat.
#[tool]
fn book(to: String) -> Seat {
    Seat { code: to }
}

/// Gives a seat back.
#[tool]
fn give_back(id: String, seat: Given<Seat>) {
    drop((id, seat.known()));
}

/// Takes two.
#[tool]
fn take_two(one: Given<Seat>, other: Given<Seat>) {
    drop((one, other));
}

/// Takes many.
#[tool]
fn take_many(seat: Given<Seat>, seats: Vec<Given<Seat>>) {
    drop((seat, seats));
}

/// Takes them by name.
#[tool]
fn take_named(seats: BTreeMap<String, u32>) {
    drop(seats);
}

/// Says something.
#[tool]
fn say(text: String) {
    drop(text);
}

fn oslo() -> book {
    book { to: "Oslo".into() }
}

fn seat() -> Seat {
    Seat { code: "A1".into() }
}

fn over() -> Failure {
    Failure::new("over", "sold out")
}

fn started<F, Fut>(function: F) -> TestRun
where
    F: Fn(Flow, ()) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<(), Failure>> + Send + 'static,
{
    let tools = [
        book::tool(),
        give_back::tool(),
        take_two::tool(),
        take_many::tool(),
        take_named::tool(),
        say::tool(),
    ];
    TestRun::start(Workflow::new("t/trip", "1", function).tools(tools), ())
}

fn why(run: &TestRun) -> Failure {
    run.output::<Value>().unwrap_err()
}

/// The record of the step, as the log has it.
fn record(events: &[Event], step: &str) -> Value {
    let started = events.iter().map(|event| json!(event));
    let mut started = started.filter(|event| event["kind"] == "step.started");
    let started = started.find(|event| event["data"]["stepId"] == step);
    let held = started.expect("it began")["data"]["input"]["ref"].clone();
    let held = held.as_str().and_then(|held| held.strip_prefix("json:"));
    serde_json::from_str(held.expect("inline")).unwrap()
}

// --- What the log has of one ---

#[test]
fn an_undo_is_kept_as_a_call_with_a_place_for_what_its_step_gave() {
    let mut run = started(|flow, ()| async move {
        let id = "b-1".to_string();
        flow.call(oslo())
            .undo(|seat| give_back {
                id: id.clone(),
                seat,
            })
            .await?;
        flow.call(oslo())
            .named("worded")
            .undo(|seat| {
                let give_back = give_back {
                    id: id.clone(),
                    seat,
                };
                flow.call(give_back).retry(2, 9 * SECOND)
            })
            .await?;
        flow.call(oslo())
            .named("untold")
            .undo(|_| say { text: id.clone() })
            .await?;
        Err(over())
    });
    for _ in 0..3 {
        run.tool_replies(book::TOOL, seat());
    }
    let ten = json!({ "attempts": 10, "backoffMs": 1000 });
    let call = json!({ "tool": "give_back", "with": { "id": "b-1" } });
    let undo = &record(run.events(), "book")["undo"];
    assert_eq!(
        (&undo["call"], &undo["outputAs"], &undo["retry"]),
        (&call, &json!("seat"), &ten)
    );
    let undo = &record(run.events(), "worded")["undo"];
    assert_eq!((&undo["call"], &undo["outputAs"]), (&call, &json!("seat")));
    assert_eq!(undo["retry"], json!({ "attempts": 2, "backoffMs": 9000 }));
    let undo = &record(run.events(), "untold")["undo"];
    assert_eq!(undo.get("outputAs"), None);

    run.tool_replies(say::TOOL, ());
    for _ in 0..2 {
        let told = run.called(give_back::TOOL).remove(0);
        assert_eq!(told.seat.known(), Some(seat()));
        run.tool_replies(give_back::TOOL, ());
    }
    assert!(Reading::of(run.events()).unwrap().owed.is_empty());
}

#[test]
fn an_undo_is_told_that_nobody_knows() {
    let mut run = started(|flow, ()| async move {
        let id = String::new();
        let book = flow.call(oslo()).timeout(SECOND);
        book.undo(|seat| give_back { id, seat }).await?;
        Ok(())
    });
    run.pass(MINUTE);
    let told = run.called(give_back::TOOL).remove(0);
    assert_eq!(told.seat, Given::default());
    assert_eq!(told.seat.known(), None);
}

#[test]
fn a_child_may_be_an_undo_and_its_step_has_the_last_part_of_its_name() {
    const BACK: DirectorName<Value, Value> = DirectorName::new("travel/back");
    let back = |flow: Flow, _: Value| async move { flow.message().await };
    let trip = |flow: Flow, (): ()| async move {
        let booked = flow.call(oslo());
        let booked = booked.undo(|seat| flow.child(BACK, &json!({ "seat": seat })));
        booked.await?;
        flow.child(BACK, &json!({})).await
    };
    let trip = Workflow::new("t/trip", "1", trip)
        .tool(book::tool())
        .child(Workflow::new("travel/back", "1", back));
    let mut run = TestRun::start(trip, ());
    run.tool_replies(book::TOOL, seat());
    let undo = &record(run.events(), "book")["undo"];
    assert_eq!(undo["outputAs"], "seat");
    assert_eq!(undo["child"]["director"], "travel/back");
    assert_eq!(undo["child"]["with"], json!({}));
    assert_eq!(record(run.events(), "back")["child"]["with"], json!({}));
}

// --- What is refused ---

/// Why the undo is refused, and that nothing was done.
fn refused<U: corbits_core::workflow::Undoing>(
    undo: impl Fn(Given<Seat>) -> U + Send + Sync + Copy + 'static,
) -> String {
    let run = started(move |flow, ()| async move {
        flow.call(oslo()).undo(undo).await?;
        Ok(())
    });
    assert!(run.state().steps.is_empty());
    assert_eq!(why(&run).code(), Some("threw"));
    why(&run).message
}

#[test]
fn what_a_step_gave_is_handed_on_once_and_whole() {
    assert_eq!(
        refused(|seat| take_two {
            one: seat.clone(),
            other: seat
        }),
        "an undo is given what its step gave once, and here as one and other"
    );
    assert_eq!(
        refused(|seat| take_many {
            seat: seat.clone(),
            seats: vec![seat]
        }),
        "an undo is given what its step gave once: as seat, and here within another argument too"
    );
    let within =
        "an undo's log has one place for what its step gave, an argument of its own: hand \
                  it over whole, and not within another argument";
    let nested = refused(|seat| take_many {
        seat: Given::default(),
        seats: vec![seat],
    });
    assert_eq!(nested, within);
    let text = |seat| say {
        text: format!("{seat:?}"),
    };
    assert_eq!(refused(text), within);
    let named = refused(|seat| take_named {
        seats: BTreeMap::from([(format!("{seat:?}"), 1)]),
    });
    assert_eq!(named, within);
    assert_eq!(
        refused(|seat| say {
            text: seat.known().expect("told").code
        }),
        "the workflow panicked: an undo is written down before its step is made, so what the step \
         gave is not known here: hand it whole to one argument, and take it apart in the tool"
    );
}

#[test]
fn what_a_step_gave_leaves_its_closure_for_no_other_step() {
    let handed = "what a step gave is handed to its undo alone: await the step to have it here";
    for is_undo in [false, true] {
        let run = started(move |flow, ()| async move {
            let mut kept = None;
            let first = flow.call(oslo()).undo(|seat| {
                kept = Some(seat);
                say { text: "x".into() }
            });
            drop(first);
            let seat = kept.expect("the closure ran");
            let id = String::new();
            if is_undo {
                // It would be told what the second step gave.
                let second = flow.call(oslo());
                second.undo(|_| give_back { id, seat }).await.map(drop)
            } else {
                flow.call(give_back { id, seat }).await
            }
        });
        assert!(why(&run).message.contains(handed), "{}", why(&run));
        assert!(run.state().steps.is_empty());
    }
}

#[test]
fn how_an_undo_is_tried_again_may_be_said_in_part() {
    let run = started(|flow, ()| async move {
        let undo = |_| {
            let say = flow.call(say { text: "x".into() });
            say.unless(["gone"]).longest(MINUTE)
        };
        flow.call(oslo()).undo(undo).await.map(drop)
    });
    let retry = &record(run.events(), "book")["undo"]["retry"];
    assert_eq!(
        *retry,
        json!({ "attempts": 10, "backoffMs": 1000, "maxBackoffMs": 60_000, "unless": ["gone"] })
    );
}

#[test]
fn a_setting_that_does_nothing_is_told_of() {
    type Set = fn(Step<Seat>) -> Step<Seat>;
    let settings: [(&str, Set); 4] = [
        ("longest", |step| step.longest(SECOND)),
        ("only", |step| step.only(["down"])),
        ("unless", |step| step.unless(["gone"])),
        ("only", |step| step.idempotent().once().only(["down"])),
    ];
    for (word, set) in settings {
        let run = started(move |flow, ()| async move { set(flow.call(oslo())).await.map(drop) });
        let says = format!(
            "book: .{word}(..) says how a step is tried again, and this one is tried once: give \
             it a .retry(..) too"
        );
        assert_eq!(why(&run), Failure::new("threw", says));
        // In whichever order they are said.
        let run = started(move |flow, ()| async move {
            set(flow.call(oslo())).retry(2, SECOND).await.map(drop)
        });
        assert_eq!(run.state().steps.len(), 1);
    }
}

#[test]
fn a_group_of_nothing_is_told_of() {
    fn none() -> Vec<Ready<Result<(), Failure>>> {
        Vec::new()
    }
    fn one() -> Vec<Ready<Result<(), Failure>>> {
        vec![ready(Ok(()))]
    }
    let run = started(|_, ()| async { first(none()).await.1 });
    let panicked = |why: &str| Failure::new("threw", format!("the workflow panicked: {why}"));
    assert_eq!(why(&run), panicked("first was given nothing to wait for"));
    let run = started(|_, ()| async { at_most(0, one()).await.remove(0) });
    assert_eq!(why(&run), panicked("at_most(0, ..) would run nothing"));
    let run = started(|_, ()| async { try_at_most(0, one()).await.map(drop) });
    assert_eq!(why(&run), panicked("try_at_most(0, ..) would run nothing"));
    // As of `at_most(all.len(), all)`.
    let run = started(|_, ()| async { try_at_most(0, none()).await.map(drop) });
    assert_eq!(run.output(), Ok(()));
}

// --- A gate in one line ---

fn asks() -> TestRun {
    let asks = |flow: Flow, (): ()| async move {
        let ask = flow.ask(Gate::answer("who")).timeout(MINUTE);
        let mut ask = ask.read::<Seat>();
        let seat = match race(&mut ask, flow.sleep(SECOND)).await {
            Either::Left(seat) => seat?,
            Either::Right(()) => ask.await?,
        };
        Ok::<_, Failure>(seat.code)
    };
    TestRun::start(Workflow::new("t", "1", asks), ())
}

#[test]
fn a_gate_is_read_as_a_type_and_is_a_step_still() {
    let mut run = asks();
    run.pass(SECOND);
    run.answer("who", GateAnswer::content(r#"{"code":"B2"}"#));
    assert_eq!(run.output(), Ok("B2".to_string()));

    let mut run = asks();
    run.answer("who", GateAnswer::content("eh"));
    assert_eq!(
        why(&run),
        Failure::new(
            "unexpected-output",
            r#"the output of step who: invalid type: string "eh", expected struct Seat"#
        )
    );
    let mut run = asks();
    run.pass(MINUTE);
    assert_eq!(why(&run).code(), Some("timeout"));
}

#[test]
fn an_approval_goes_on_or_fails_as_denied() {
    let start = || {
        started(|flow, ()| async move {
            let ask = flow.ask(Gate::approval("manager")).timeout(MINUTE);
            ask.approved().await
        })
    };
    let mut run = start();
    run.answer("manager", GateAnswer::approved());
    assert_eq!(run.output(), Ok(()));
    let mut run = start();
    run.answer("manager", GateAnswer::denied("too dear"));
    assert_eq!(why(&run), Failure::new(DENIED, "too dear"));
    let mut run = start();
    let no = serde_json::from_value(json!({ "decision": "denied" }));
    run.answer("manager", no.unwrap());
    assert_eq!(why(&run), Failure::new(DENIED, "a person said no"));
}

#[test]
fn the_undo_of_a_gate_is_given_the_whole_answer_or_refused() {
    let ask = |flow: &Flow| flow.ask(Gate::answer("who"));
    let run = started(move |flow, ()| async move {
        let ask = ask(&flow).read::<Seat>();
        let id = String::new();
        ask.undo(|seat| give_back { id, seat }).await.map(drop)
    });
    assert!(why(&run).message.contains("say .undo(..) first"));
    let mut run = started(move |flow, ()| async move {
        let ask = ask(&flow).undo(|_| say { text: "x".into() });
        ask.read::<Seat>().await?;
        Err(over())
    });
    run.answer("who", GateAnswer::content(r#"{"code":"B2"}"#));
    run.tool_replies(say::TOOL, ());
    assert_eq!(why(&run), over());
}
