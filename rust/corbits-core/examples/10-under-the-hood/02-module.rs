//! A module: events, inputs and ops of a program's own, with a state folded
//! from them beside the run's. Here it counts the stock of a shop: a director
//! records what it finds, a person sends what was delivered, and what is
//! short is ordered. `cargo run --example module`
//!
//! It prints:
//!
//! ```text
//! ordered 7 lamps
//! 10 lamps after 1 order
//! ```

use std::sync::Arc;

use corbits_core::modules::{
    EventName, InputName, InvalidModule, Module, ModuleOf, OpEvent, OpName, StateName,
};
use corbits_core::{DirectorError, DirectorFn, Draft, LocalRuntime, On, Shaped};
use serde::{Deserialize, Serialize};

/// So many of a thing.
#[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
struct Lamps {
    lamps: u32,
}

/// What the module keeps of a run.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Stock {
    lamps: u32,
    orders: u32,
}

const STOCK: StateName<Stock> = StateName::new("stock");
const FOUND: EventName<Lamps> = EventName::new("stock", "found");
const DELIVERED: InputName<Lamps> = InputName::new("stock", "delivered");
const ORDER: OpName<Lamps, Lamps> = OpName::new("stock", "order");

/// How many the shop wants on its shelf.
const WANTED: u32 = 10;

fn stock() -> Result<Arc<dyn Module>, InvalidModule> {
    ModuleOf::new(STOCK, 1)
        .event(FOUND, |stock, found| stock.lamps += found.lamps)
        .input(DELIVERED, |stock, delivered| stock.lamps += delivered.lamps)
        .op(ORDER, |stock, order| {
            if let OpEvent::Answered { result: Ok(_), .. } = order {
                stock.orders += 1;
            }
        })
        .build()
}

fn restock(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => {
            let found: Lamps = run.input()?;
            run.record(FOUND, &found);
            let lamps = WANTED.saturating_sub(found.lamps);
            run.call_op_once("restock", ORDER, &Lamps { lamps });
        }
        On::OpReply(reply) if reply.is(ORDER) => {
            reply.read(ORDER)?;
            run.await_input(DELIVERED);
        }
        On::ModuleInput(input) if input.is(DELIVERED) => {
            // The module counted it before the director is told.
            let stock = run.module_state(STOCK)?;
            if stock.lamps >= WANTED {
                run.complete(stock);
            } else {
                run.await_input(DELIVERED);
            }
        }
        _ => {}
    }
    Ok(())
}

fn shop() -> Result<DirectorFn, InvalidModule> {
    Ok(DirectorFn::new("shop/restock", "1", restock).module(stock()?))
}

/// What serves the op: a supplier, a database, whatever answers.
async fn order(wanted: Lamps) -> Result<Lamps, String> {
    println!("ordered {} lamps", wanted.lamps);
    Ok(wanted)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let shop = shop()?;
    let runtime = LocalRuntime::builder()
        .director(shop.clone())
        .op(ORDER, order)
        .build()?;

    let run = runtime.start(&shop, Lamps { lamps: 3 }).await?;
    for lamps in [4, 3] {
        run.settled().await?;
        run.send_input(DELIVERED, &Lamps { lamps }).await?;
    }
    let stock: Stock = run.output().await?;
    println!("{} lamps after {} order", stock.lamps, stock.orders);
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;
    use corbits_core::Failure;

    use super::*;

    #[test]
    fn a_shelf_is_filled_by_what_is_delivered() {
        let mut run = TestRun::start(shop().unwrap(), Lamps { lamps: 3 });
        run.op_replies(ORDER, Lamps { lamps: 7 });
        run.send_input(DELIVERED, &Lamps { lamps: 4 });
        assert_eq!(run.state().module_state(STOCK).unwrap().lamps, 7);
        run.send_input(DELIVERED, &Lamps { lamps: 3 });
        let full = Stock {
            lamps: 10,
            orders: 1,
        };
        assert_eq!(run.output(), Ok(full));
    }

    #[test]
    fn an_order_nobody_takes_fails_the_run() {
        let mut run = TestRun::start(shop().unwrap(), Lamps { lamps: 3 });
        run.op_fails(ORDER, Failure::new("closed", "on Sundays"));
        let why = run.output::<Stock>().unwrap_err();
        assert_eq!(why.code(), Some("closed"));
    }
}
