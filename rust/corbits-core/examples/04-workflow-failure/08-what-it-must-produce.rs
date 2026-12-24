//! A workflow's type says what it must produce. One that answers a `Parcel`
//! has to say what becomes of an order with none: fail it. One for which no
//! parcel is fine answers an `Option`, and completes. Neither is left to
//! whoever reads the run. `cargo run --example what-it-must-produce`

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Order {
    id: String,
    in_stock: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct Parcel {
    number: String,
}

/// Ships an order.
#[tool]
fn ship(order: String) -> Parcel {
    let number = format!("P-{order}");
    Parcel { number }
}

/// Ships what is in stock, and nothing otherwise.
async fn ship_if_there(flow: Flow, order: Order) -> Result<Option<Parcel>, Failure> {
    if !order.in_stock {
        return Ok(None);
    }
    flow.call(ship { order: order.id }).await.map(Some)
}

/// Ships the order, or fails.
async fn must_ship(flow: Flow, order: Order) -> Result<Parcel, Failure> {
    let id = order.id.clone();
    let parcel = ship_if_there(flow, order).await?;
    parcel.ok_or_else(|| Failure::new("not-shipped", format!("{id} is not in stock")))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let missing = || Order {
        id: "A-1".into(),
        in_stock: false,
    };

    let lenient = Workflow::new("shop/ship-if-there", "1", ship_if_there).tool(ship::tool());
    let run = runtime.start(&lenient, missing()).await?;
    println!("{:?}", run.output::<Option<Parcel>>().await?); // None

    let strict = Workflow::new("shop/must-ship", "1", must_ship).tool(ship::tool());
    let run = runtime.start(&strict, missing()).await?;
    println!("{}", run.output::<Parcel>().await.unwrap_err());
    // the run failed: not-shipped: A-1 is not in stock

    let there = Order {
        id: "A-2".into(),
        in_stock: true,
    };
    let run = runtime.start(&strict, there).await?;
    println!("{:?}", run.output::<Parcel>().await?); // Parcel { number: "P-A-2" }
    Ok(())
}
