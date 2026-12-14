// The function of examples/06-workflow-code/03-a-stored-workflow.ts: a
// ticket as the triage agent reads it.
use serde::Deserialize;

#[derive(Deserialize)]
struct Ticket {
    order: String,
    text: String,
}

fn ticket(ticket: Ticket) -> Result<String, String> {
    let text = ticket.text.trim();
    if text.is_empty() {
        return Err(format!(
            "the ticket for order {} says nothing",
            ticket.order
        ));
    }
    Ok(format!("Order {}: {}", ticket.order, text))
}

corbits_fn::export!(ticket);
