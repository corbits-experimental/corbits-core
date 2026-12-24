//! A workflow that fails undoes all it did. One that goes on without a step
//! has that step alone undone: take its `handle` before you await it, and
//! `flow.undo` it after. Here a hotel is booked, turns out to be no good, and
//! is given back for another. `cargo run --example go-on-without-a-step`
//!
//! It prints:
//!
//! ```text
//! booked the Ritz
//! gave the Ritz back
//! booked the Plaza
//! Plaza
//! ```

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

/// Books a room.
#[tool]
fn book(hotel: String) {
    println!("booked the {hotel}");
}

/// Gives a room back.
#[tool]
fn give_back(hotel: String) {
    println!("gave the {hotel} back");
}

/// Hires a car at a hotel's door.
#[tool]
fn hire_car(hotel: String) -> Result<(), Failure> {
    if hotel == "Ritz" {
        return Err(Failure::new("no-cars", "none at the Ritz"));
    }
    Ok(())
}

async fn trip(flow: Flow, hotels: Vec<String>) -> Result<String, Failure> {
    for hotel in hotels {
        let room = flow.call(book {
            hotel: hotel.clone(),
        });
        let mut room = room.undo(|_| give_back {
            hotel: hotel.clone(),
        });
        let booked = room.handle();
        room.await?;

        let car = hire_car {
            hotel: hotel.clone(),
        };
        if flow.call(car).await.is_ok() {
            return Ok(hotel);
        }
        flow.undo(&booked).await?;
    }
    Err(Failure::new("no-trip", "no hotel has a car"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let tools = [book::tool(), give_back::tool(), hire_car::tool()];
    let trip = Workflow::new("trip", "1", trip).tools(tools);
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&trip, ["Ritz", "Plaza"]).await?;
    println!("{}", run.output::<String>().await?);
    Ok(())
}
