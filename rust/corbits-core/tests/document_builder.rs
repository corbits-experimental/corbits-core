//! `DocumentBuilder`: what it writes, and what `build` says of a mistake. The
//! examples `document_*` hold whole programs; `tests/document_random.rs` holds
//! it to every document there is.

use std::time::Duration;

use corbits_core::document::{
    call, compute, first_of, later, list, object, race, run, tool, wait, DocumentBuilder,
    InvalidDocument, Later, NewStep, StepRef, Unknown,
};
use corbits_core::{json, tool, DirectorName, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const S: Duration = Duration::from_secs(1);

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    id: String,
    item: String,
    cents: u32,
    #[serde(rename = "a.b")]
    dotted: String,
}

#[derive(Serialize, Deserialize, Shaped)]
struct Payment {
    number: String,
}

/// Sets the goods aside.
#[tool]
fn reserve(order: String, item: String) -> String {
    order + &item
}

/// Charges the card.
#[tool]
fn charge(order: String, cents: u32) -> Payment {
    let number = format!("{order}{cents}");
    Payment { number }
}

/// Ships the goods.
#[tool]
fn ship(order: String, shelf: String) -> Payment {
    let number = order + &shelf;
    Payment { number }
}

type Built = Result<WorkflowDocument, InvalidDocument>;

/// An order whose goods are reserved, and what `more` adds.
fn with(more: impl FnOnce(&mut DocumentBuilder, Later<Order>, StepRef<String>)) -> Built {
    let mut doc = DocumentBuilder::new("shop/order");
    let order: Later<Order> = doc.input();
    let goods = call!(reserve {
        order: order.id,
        item: order.item,
    });
    let shelf = doc.add("reserve", goods);
    more(&mut doc, order, shelf);
    doc.build()
}

/// Holds what is said of `made` to these words, after the document's id.
#[track_caller]
fn refused(made: Built, code: &str, words: &str) {
    let why = made.expect_err("a mistake");
    let said = why.to_string();
    assert!(said.contains(words), "said   {said}\nwanted {words}");
    assert!(said.starts_with("workflow shop/order: "), "{said}");
    assert_eq!(why.code(), code, "{said}");
}

#[test]
fn an_id_that_names_no_step_or_two_is_refused() {
    let after = with(|doc, _, _| {
        doc.add("mail", tool("mail").after("reserv"));
    });
    refused(
        after,
        "names",
        "step mail: after names reserv, which is not a step; did you mean reserve? (at /steps/mail/after/0)",
    );
    let twice = with(|doc, _, _| {
        doc.add("reserve", tool("x"));
    });
    refused(
        twice,
        "id",
        "step reserve: is there already; give this one another id, or say `replace` (at /steps/reserve)",
    );
    let replace = with(|doc, _, _| {
        doc.replace("reserv", tool("x"));
    });
    refused(
        replace,
        "names",
        "replace names reserv, which is not a step; did you mean reserve? (at /steps/reserv)",
    );
    let change = with(|doc, _, _| doc.change("reserv", |step| step.timeout(S)));
    refused(
        change,
        "names",
        "change names reserv, which is not a step; did you mean reserve?",
    );
    let remove = with(|doc, _, _| doc.remove("reserv"));
    refused(remove, "names", "remove names reserv, which is not a step");
}

#[test]
fn what_a_step_no_longer_gives_is_not_read() {
    let removed = with(|doc, order, shelf| {
        doc.remove(&shelf);
        doc.add(
            "ship",
            call!(ship {
                order: order.id,
                shelf: shelf,
            }),
        );
    });
    refused(
        removed,
        "path",
        "step ship: path steps.reserve.output names reserve, which is not a step (at /steps/ship/input/object/shelf/from)",
    );
    let replaced = with(|doc, order, shelf| {
        let other = call!(ship {
            order: order.id,
            shelf: "x",
        });
        doc.replace("reserve", other);
        doc.add(
            "ship",
            call!(ship {
                order: order.id,
                shelf: shelf,
            }),
        );
    });
    refused(
        replaced,
        "field",
        "step ship: reads what reserve gave before it was replaced, a String, and it gives a Payment now; read what `replace` gave (at /steps/ship/input)",
    );
    // The same type, or the same step changed, is read as before.
    with(|doc, order, shelf| {
        let again = call!(reserve {
            order: "a",
            item: "x",
        });
        doc.replace("reserve", again);
        doc.change("reserve", |step| step.retry(5, S));
        doc.add(
            "ship",
            call!(ship {
                order: order.id,
                shelf: shelf,
            }),
        );
    })
    .unwrap();
}

#[test]
fn a_step_of_another_builder_is_refused() {
    let mut two = DocumentBuilder::new("two");
    let other = two.add("other", wait(S));
    let read = with(|doc, _, _| {
        doc.add("other", wait(S));
        doc.add("a/b", tool("t").input(&other));
    });
    refused(
        read,
        "names",
        "step a/b: other is a step of another DocumentBuilder; the one of this id here is `doc.step(\"other\")` (at /steps/a~1b/input)",
    );
    let after = with(|doc, _, _| {
        doc.add("other", wait(S));
        doc.add("ship", tool("x").after(&other));
    });
    refused(
        after,
        "names",
        "step ship: other is a step of another DocumentBuilder",
    );
}

#[test]
fn an_output_that_may_be_missing_says_what_to_write() {
    let made = with(|doc, order, shelf| {
        let paid = call!(ship {
            order: order.id,
            shelf: shelf,
        });
        let paid = doc.add("ship", paid.when(order.id.equals("x")));
        doc.output(first_of([&paid.number]));
        doc.add("z", tool("z").input(&shelf));
    });
    refused(
        made,
        "output-absent",
        "its output: when z completed, its `.or(..)` (none of steps.ship.output.number) has no value; end it in a value known now (at /output)",
    );
}

/// The builder's words stand for the format's alone, and not for a part of
/// what someone called a step.
#[test]
fn a_step_called_as_the_format_speaks_keeps_its_name() {
    let made = with(|doc, order, _| {
        let paid = tool("pay").input(&order).when(order.id.equals("x"));
        let paid = doc.add("firstOf", paid);
        doc.output(&paid);
    });
    let why = made.unwrap_err();
    assert_eq!(why.code(), "output-absent");
    let said = why.to_string();
    assert!(said.contains("steps.firstOf.output is not sure"), "{said}");
    assert!(said.contains("; read it by `.or(..)`, ending"), "{said}");

    let made = with(|doc, order, _| {
        let paid = doc.add("onFailure", tool("pay").input(&order));
        doc.add("tell", tool("tell").input(&paid.error().message));
    });
    let said = made.unwrap_err().to_string();
    assert!(
        said.contains("reads the error of onFailure, which has neither `.on_failure(..)`"),
        "{said}"
    );
}

#[test]
fn a_race_that_cannot_be_is_refused() {
    let winner = with(|doc, order, _| {
        let asked = race()
            .racer("manager", tool("ask"))
            .racer("nobody", wait(S));
        let asked = doc.add("answer", asked.input(&order));
        let late = tool("t").input(&order);
        doc.add("late", late.when(asked.winner.equals("nobdy")));
    });
    refused(
        winner,
        "winner",
        "step late: steps.answer.output.winner is never \"nobdy\"; its racers are manager, nobody (at /steps/late/when)",
    );
    let inputs = with(|doc, order, _| {
        let one = call!(charge {
            order: order.id,
            cents: 1,
        });
        let two = call!(charge {
            order: order.id,
            cents: 2,
        });
        doc.add("r", race().racer("a", one).racer("b", two));
    });
    refused(
        inputs,
        "field",
        "step r: racer a and racer b are given different things, and all racers read one input, the race's: give each what any needs, or run them as steps of their own (at /steps/r/race)",
    );
    let names = with(|doc, _, _| {
        doc.add("r", race().racer("a", wait(S)).racer("a", wait(S)));
    });
    refused(
        names,
        "field",
        "step r: two racers are named a (at /steps/r/race)",
    );
    let alone = with(|doc, order, _| {
        doc.add("r", race().racer("a", wait(S)).input(&order));
    });
    refused(
        alone,
        "racers",
        "step r: a race has two racers at least (at /steps/r/race)",
    );
}

#[test]
fn a_value_that_json_or_a_path_cannot_say_is_refused() {
    let input = |input: fn(Later<Order>) -> Later<Unknown>| {
        with(|doc, order, _| {
            doc.add("o", tool("t").input(input(order)));
        })
    };
    refused(
        input(|order| object().with("k", 1).with("k", &order.id).read()),
        "field",
        "step o: an object is given its key \"k\" twice (at /steps/o/input)",
    );
    refused(
        input(|order| order.dotted.read()),
        "field",
        "step o: no path can say the key \"a.b\", for its dots and brackets",
    );
    refused(
        input(|_| later!(u64::MAX).read()),
        "field",
        "step o: a value written into it: 18446744073709551615 is past 2^53, where a log's numbers round: send it as text (at /steps/o/input)",
    );
    refused(
        input(|_| later!(f64::NAN).read()),
        "field",
        "step o: a value written into it is NaN, which JSON cannot say (at /steps/o/input)",
    );
    refused(
        input(|_| later!("text").path("k")),
        "field",
        "step o: {\"literal\":\"text\"} holds no k that can be read (at /steps/o/input)",
    );
}

#[test]
fn a_time_or_a_count_that_cannot_be_is_refused() {
    let added = |step: NewStep<Unknown>| {
        with(|doc, _, _| {
            doc.add("o", step.input(1));
        })
    };
    refused(
        added(tool("t").timeout(Duration::MAX)),
        "field",
        "is past 2^53 milliseconds, where a document's numbers round (at /steps/o/timeoutMs)",
    );
    refused(
        added(tool("t").timeout(Duration::from_micros(500))),
        "count",
        "step o: timeoutMs must be a positive integer, got 0.5 (at /steps/o/timeoutMs)",
    );
    refused(
        added(tool("t").retry(0, S)),
        "count",
        "step o: retry.attempts must be a positive integer, got 0 (at /steps/o/retry/attempts)",
    );
}

#[test]
fn why_a_step_failed_is_for_its_handler_alone() {
    const WORDS: &str = "reads why another step failed, which only the step written in its `compensate_with` or `on_failure_with` is told; elsewhere it is `.error()` of what `add` gave";
    fn kept(doc: &mut DocumentBuilder) -> Later<String> {
        let mut kept = None;
        let step = tool("t").compensate_with("q", |failed| {
            kept = Some(failed.message.clone());
            tool("t").input(&failed.message)
        });
        doc.add("p", step);
        kept.unwrap()
    }
    let step = with(|doc, _, _| {
        let kept = kept(doc);
        doc.add("o", tool("t").input(kept));
    });
    refused(step, "path", &format!("step o: {WORDS} (at /steps/o)"));
    let output = with(|doc, _, _| {
        let kept = kept(doc);
        doc.output(kept);
    });
    refused(output, "path", &format!("its output: {WORDS} (at /output)"));

    // A handler's handler is told of both.
    let nested = with(|doc, _, _| {
        let step = tool("t").compensate_with("q", |failed| {
            let clean = tool("t").input(&failed.message);
            clean.on_failure_with("r", |again| {
                tool("u").input(list([&failed.message, &again.message]))
            })
        });
        doc.add("p", step);
    });
    assert_eq!(
        nested.unwrap().as_json()["steps"]["r"]["input"],
        json!({ "list": [{ "from": "steps.p.error.message" }, { "from": "steps.q.error.message" }] })
    );
}

#[test]
fn a_step_of_json_is_held_to_the_same_rules() {
    let step = |step: Value| {
        with(|doc, _, _| {
            doc.add("o", NewStep::from_json(step));
        })
    };
    refused(
        step(json!(5)),
        "field",
        "step o: a step is an object, got 5 (at /steps/o)",
    );
    refused(
        step(json!({ "compute": "f", "retry": { "attempts": 1, "backoffMs": 1 } })),
        "field",
        "step o: a compute step takes no field retry (at /steps/o/retry)",
    );
    // Every mistake is told at once.
    let many = with(|doc, _, _| {
        doc.add("a", tool("t").input(f64::NAN));
        doc.add("b", tool("t").input(f64::INFINITY));
        doc.output(f64::NAN);
    });
    assert_eq!(many.unwrap_err().problems().len(), 3);
}

#[test]
fn a_mistake_is_forgotten_once_it_is_mended_and_not_before() {
    const WORDS: &str = "is NaN, which JSON cannot say";
    with(|doc, _, _| {
        doc.add("z", tool("f").input(f64::NAN).input(5));
        doc.add("y", tool("f").input(5).timeout(Duration::MAX).timeout(S));
        doc.add("x", tool("f").input(f64::NAN));
        doc.change("x", |step| step.input(5));
        doc.add("w", tool("f").input(f64::NAN));
        doc.remove("w");
        doc.output(f64::NAN);
        doc.output(1);
    })
    .unwrap();

    let changed = with(|doc, _, _| {
        doc.add("o", tool("t").input(f64::NAN));
        doc.change("o", |step| step.retry(2, S));
    });
    refused(changed, "field", WORDS);
    let copied = with(|doc, _, _| {
        let mut other = DocumentBuilder::new("other");
        other.add("o", tool("t").input(f64::NAN));
        doc.add("o", other.copy("o").unwrap());
    });
    refused(copied, "field", WORDS);
}

/// A handler runs for the failure alone, so it has no `when` of its own.
#[test]
fn whens_add_up_and_leave_a_handler_alone() {
    let made = with(|doc, order, _| {
        doc.when(order.id.equals("x"), |doc| {
            doc.when(order.item.equals("y"), |doc| {
                let step = tool("t").input(&order);
                let step = step.compensate_with("q", |why| tool("t").input(&why.message));
                doc.add("p", step.when(order.cents.equals(5_u32)));
            });
        });
    });
    let made = made.unwrap();
    let is =
        |path: &str, value: Value| json!({ "equals": [{ "from": path }, { "literal": value }] });
    let steps = &made.as_json()["steps"];
    let when = steps["p"]["when"].to_string();
    for one in [
        is("input.id", json!("x")),
        is("input.item", json!("y")),
        is("input.cents", json!(5)),
    ] {
        assert!(when.contains(&one.to_string()), "{when}");
    }
    assert!(steps["q"].get("when").is_none());
}

/// Two branches that meet again, and a step that stands in for another.
#[test]
fn what_either_step_gave_is_read_by_or() {
    #[derive(Serialize, Deserialize, Shaped)]
    struct Hire {
        name: String,
        remote: bool,
    }
    /// What a hire works with.
    #[tool]
    fn kit(name: String) -> String {
        name
    }
    const WRITER: DirectorName<String> = DirectorName::new("writer");

    let mut doc = DocumentBuilder::new("onboard");
    let hire: Later<Hire> = doc.input();
    let laptop = call!(kit { name: hire.name });
    let laptop = doc.add("laptop", laptop.when(&hire.remote));
    let desk = doc.when(hire.remote.not(), |doc| {
        doc.add("desk", call!(kit { name: hire.name }))
    });
    let welcome = run(WRITER).input(&hire.name);
    let welcome = welcome.on_failure_with("plain", |_| compute("greet").input(&hire.name));
    let welcome = doc.add("welcome", welcome);
    let welcome = welcome.or(doc.step::<String>("plain")).or("hello");
    let given = object()
        .with("kit", laptop.or(&desk).or("none"))
        .with("welcome", &welcome);
    doc.output(given);

    let made = doc.build().unwrap();
    let from = |path: &str| json!({ "from": path });
    assert_eq!(
        made.as_json()["steps"]["desk"]["when"],
        json!({ "equals": [from("input.remote"), { "literal": false }] })
    );
    assert_eq!(
        made.as_json()["output"],
        json!({ "object": {
            "kit": { "firstOf": [from("steps.laptop.output"), from("steps.desk.output"), { "literal": "none" }] },
            "welcome": { "firstOf": [from("steps.welcome.output"), from("steps.plain.output"), { "literal": "hello" }] },
        } })
    );
}

#[test]
fn a_loop_of_whens_is_read() {
    let mut doc = DocumentBuilder::new("whens");
    let given: Later<Unknown> = doc.input();
    let mut last = given.path("a");
    for n in 0..200 {
        let step = doc.when(given.path("x").equals(n), |doc| {
            doc.add(format!("s{n}"), tool("t"))
        });
        last = step.or(&last);
    }
    doc.output(last.or("none"));
    assert_eq!(doc.build().unwrap().steps().count(), 200);
}

/// Steps that a model answered with, and the step this program puts last.
#[test]
fn a_plan_of_json_steps_gets_a_step_of_rust() {
    let plan =
        json!({ "fetch": { "tool": "fetch" }, "sum": { "run": "writer", "after": ["fetch"] } });
    let mut doc = DocumentBuilder::new("plan");
    let mut told = tool("mail").input("the plan is done");
    for (name, step) in plan.as_object().unwrap() {
        told = told.after(doc.add(name, NewStep::from_json(step.clone())));
    }
    doc.add("mail", told);
    let made = doc.build().unwrap();
    assert_eq!(
        made.as_json()["steps"]["mail"]["after"],
        json!(["fetch", "sum"])
    );
}

/// As an editor's backend holds one between two requests.
#[tokio::test]
async fn a_builder_goes_to_another_task() {
    let stored = with(|_, _, _| {}).unwrap();
    let mut doc = DocumentBuilder::from(&stored);
    let task = tokio::spawn(async move {
        tokio::task::yield_now().await;
        doc.add("mail", tool("mail"));
        doc.remove("reserve");
        doc.id("shop/mail");
        doc
    });
    let made = task.await.unwrap().build().unwrap();
    let mail = json!({ "id": "shop/mail", "steps": { "mail": { "tool": "mail" } } });
    assert_eq!(made.as_json(), &mail);
}
