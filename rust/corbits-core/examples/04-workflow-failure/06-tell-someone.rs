//! A workflow can tell someone outside it that a step failed, and go on or
//! fail as it sees fit. A message goes out as a tool: `#[with]` hands it the
//! mailer, which no log sees. What the step was given is still in the
//! function's hands, and why it failed is the `Err`.
//! `cargo run --example tell-someone`

use std::sync::{Arc, Mutex};

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

/// Stands for a client of a mail service: it keeps what it is given.
#[derive(Default)]
struct Mailer(Mutex<Vec<String>>);

/// Pays an order back.
#[tool]
fn refund(order: String) -> Result<String, Failure> {
    let why = format!("the card of {order} expired");
    Err(Failure::new("card-expired", why))
}

/// Mails someone.
#[tool]
fn mail(#[with] mailer: Arc<Mailer>, to: String, subject: String, text: String) {
    let mail = format!("{to}: {subject}: {text}");
    mailer.0.lock().unwrap().push(mail);
}

async fn pay_back(flow: Flow, order: String) -> Result<Option<String>, Failure> {
    let refund = refund {
        order: order.clone(),
    };
    match flow.call(refund).await {
        Ok(receipt) => Ok(Some(receipt)),
        Err(why) => {
            let mail = mail {
                to: "ops@example.com".into(),
                subject: format!("No refund for {order}"),
                text: why.message,
            };
            flow.call(mail).await?;
            Ok(None)
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mailer = Arc::new(Mailer::default());
    let pay_back =
        Workflow::new("refund", "1", pay_back).tools([refund::tool(), mail::tool(mailer.clone())]);
    let runtime = LocalRuntime::builder().build()?;

    let run = runtime.start(&pay_back, "A-1042").await?;
    println!("{:?}", run.output::<Option<String>>().await?); // None
    println!("{}", mailer.0.lock().unwrap()[0]);
    // ops@example.com: No refund for A-1042: the card of A-1042 expired
    Ok(())
}
