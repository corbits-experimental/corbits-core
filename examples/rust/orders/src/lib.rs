// The rules of examples/06-workflow-code/04-an-order.ts: what makes an
// order one to take, and which settlement is its charge's.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Order {
    id: String,
    cents: u64,
    channels: Vec<String>,
}

#[derive(Serialize)]
struct Checked {
    id: String,
    cents: u64,
    channels: Vec<String>,
    // A person looks at an order above $100 before it is charged.
    review: bool,
    summary: String,
}

fn validate(order: Order) -> Result<Checked, String> {
    if order.cents == 0 {
        return Err(format!("order {} is for nothing", order.id));
    }
    if order.channels.is_empty() {
        return Err(format!("order {} names no channel to tell", order.id));
    }
    Ok(Checked {
        summary: format!(
            "Order {} for ${}.{:02}",
            order.id,
            order.cents / 100,
            order.cents % 100
        ),
        review: order.cents > 10_000,
        id: order.id,
        cents: order.cents,
        channels: order.channels,
    })
}

#[derive(Deserialize)]
struct Settlement {
    #[serde(rename = "chargeId")]
    charge_id: String,
    paid: bool,
}

// A receive's `where`: the settlement that arrived, and the step's input,
// the charge it waits on.
fn settles((settlement, charge_id): (Settlement, String)) -> Result<bool, String> {
    Ok(settlement.charge_id == charge_id && settlement.paid)
}

corbits_fn::export!(validate, settles);
