// The director of examples/10-under-the-hood/02-a-director-in-rust.ts: a
// whole `decide`. It asks a tool how many of the ordered item are in stock,
// then completes with whether to reorder.
use corbits_fn::director::{Cause, Command, State};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Order {
    sku: Option<String>,
}

#[derive(Serialize)]
struct Lookup {
    sku: String,
}

#[derive(Deserialize)]
struct Stock {
    units: u32,
}

#[derive(Serialize)]
struct Answer {
    units: u32,
    reorder: bool,
}

fn decide((state, cause): (State, Cause)) -> Result<Vec<Command>, String> {
    Ok(match cause {
        Cause::Started { .. } => {
            let order: Order = state.input()?;
            let sku = order.sku.ok_or("an order names a sku")?;
            vec![Command::run_tool("count-1", "stock_level", Lookup { sku })]
        }
        Cause::Outcome { event } => match event.tool_content::<Stock>() {
            Ok(Stock { units }) => vec![Command::complete(&Answer {
                units,
                reorder: units < 5,
            })],
            Err(failure) => vec![Command::fail(failure)],
        },
        Cause::Input { .. } => vec![],
    })
}

corbits_fn::export!(decide);
