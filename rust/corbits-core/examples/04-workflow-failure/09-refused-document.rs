//! Some mistakes show in a document alone. `build` refuses those before
//! anything runs, and `parse` does so with one that was stored: each is told
//! with its step and what to change. An async function cannot make them, since
//! what it reads it has awaited. `cargo run --example refused-document`

use corbits_core::document::{call, DocumentBuilder, InvalidDocument, Later, StepRef};
use corbits_core::{tool, Shaped};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    item: String,
    cents: u32,
}

/// Packs the goods, and answers the parcel.
#[tool]
fn pack(item: String) -> String {
    format!("a {item}")
}

/// Charges the card, and answers the charge's id.
#[tool]
fn charge(cents: u32) -> String {
    format!("ch_{cents}")
}

/// Ships a parcel that was paid for.
#[tool]
fn ship(parcel: String, charge: String) -> String {
    format!("{parcel}, paid by {charge}")
}

/// Tells the customer something.
#[tool]
fn tell(text: String, charge: Option<String>) -> String {
    format!("{text} {charge:?}")
}

/// The order all but one of the mistakes are made in, up to its charge.
fn started() -> (DocumentBuilder, Later<Order>, StepRef<String>) {
    let mut doc = DocumentBuilder::new("order");
    let order: Later<Order> = doc.input();
    let charge = call!(charge { cents: order.cents }).on_failure_with("apologize", |failed| {
        call!(tell {
            text: failed.message,
            charge: None,
        })
    });
    let charge = doc.add("charge", charge);
    (doc, order, charge)
}

/// Reads the charge and the apology, so the card must be both paid and declined.
fn can_never_run() -> InvalidDocument {
    let (mut doc, _, charge) = started();
    let sorry: StepRef<String> = doc.step("apologize");
    let notify = call!(tell {
        text: sorry,
        charge: charge,
    });
    doc.add("notify", notify);
    doc.build().unwrap_err()
}

/// Ships nothing when the card is declined, and does not say what the run gives then.
fn may_have_no_output() -> InvalidDocument {
    let (mut doc, order, charge) = started();
    let parcel = doc.add("pack", call!(pack { item: order.item }));
    let shipped = doc.add("ship", call!(ship { parcel, charge }));
    doc.output(shipped);
    doc.build().unwrap_err()
}

/// Packs after it ships, and ships what it packed.
fn waits_on_itself() -> InvalidDocument {
    let mut doc = DocumentBuilder::new("order");
    let order: Later<Order> = doc.input();
    let pack = call!(pack { item: order.item }).after("ship");
    let parcel = doc.add("pack", pack);
    let ship = call!(ship {
        parcel,
        charge: "none",
    });
    doc.add("ship", ship);
    doc.build().unwrap_err()
}

/// Reads why the charge failed, when that failure ends the run.
fn reads_what_fails_the_run() -> InvalidDocument {
    let mut doc = DocumentBuilder::new("order");
    let order: Later<Order> = doc.input();
    let charge = doc.add("charge", call!(charge { cents: order.cents }));
    let apologize = call!(tell {
        text: charge.error().message,
        charge: None,
    });
    doc.add("apologize", apologize);
    doc.build().unwrap_err()
}

fn main() {
    println!("{}", can_never_run());
    // workflow order: step notify: can never run: notify reads steps.charge.output, which charge has only once it completed, and apologize reads steps.charge.error.message, which charge has only once it failed; read steps that exclude each other by `.or(..)` (`firstOf` in JSON) (at /steps/notify)

    println!("{}", may_have_no_output());
    // workflow order: its output: when apologize completed, steps.ship.output is not sure to have a value (ship reads charge, and charge may hand its failure to apologize); read it by `.or(..)`, ending in a value known now (`firstOf` in JSON) (at /output)

    println!("{}", waits_on_itself());
    // workflow order: steps pack -> ship -> pack wait on each other in a cycle (at /steps/pack)

    println!("{}", reads_what_fails_the_run());
    // workflow order: step apologize: path steps.charge.error.message reads the error of charge, which has neither `.on_failure(..)` nor `.compensate(..)`; its failure fails the run, so nothing reads it (at /steps/apologize/input/object/text/from)
}
