// The director of examples/10-under-the-hood/02-a-director-in-rust.ts: a
// whole `decide`. It asks a tool how many of the ordered item are in stock,
// then completes with whether to reorder.
use corbits_fn::director::{Draft, Failure, On, ToolName};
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

const STOCK_LEVEL: ToolName<Lookup, Stock> = ToolName::new("stock_level");

#[derive(Serialize)]
struct Answer {
    units: u32,
    reorder: bool,
}

fn decide(run: &mut Draft) -> Result<(), Failure> {
    match run.on() {
        On::Started => {
            let order: Order = run.input()?;
            let sku = order.sku.ok_or("an order names a sku")?;
            run.call_tool_as("count-1", STOCK_LEVEL, &Lookup { sku });
        }
        // It calls one tool, so any reply is that one's.
        On::ToolReply(_, reply) => {
            let Stock { units } = reply.read(STOCK_LEVEL)?;
            run.complete(Answer {
                units,
                reorder: units < 5,
            });
        }
        _ => {}
    }
    Ok(())
}

corbits_fn::export!(decide);
