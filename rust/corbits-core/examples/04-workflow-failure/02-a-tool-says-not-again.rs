//! The tool knows best whether another try is any use, and when. A `retry`
//! heeds what its `Failure` says: `with_retryable(false)` ends it whatever tries
//! are left, and `with_retry_after` waits as long as the tool asks, where the
//! step would have tried sooner. `cargo run --example a-tool-says-not-again`

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

static TRIES: AtomicU32 = AtomicU32::new(0);
const BUSY_FOR: Duration = Duration::from_millis(200);

/// Reserves a seat, and answers its number.
#[tool]
fn reserve_seat(show: String) -> Result<String, Failure> {
    let tries = TRIES.fetch_add(1, Ordering::Relaxed);
    if show == "Hamlet" {
        return Err(Failure::new("sold-out", "no seat is left").with_retryable(false));
    }
    if tries == 0 {
        return Err(Failure::new("busy", "too many ask").with_retry_after(BUSY_FOR));
    }
    Ok(format!("a seat for {show} at try {}", tries + 1))
}

async fn book(flow: Flow, show: String) -> Result<String, Failure> {
    let seat = flow.call(reserve_seat { show });
    seat.retry(5, Duration::from_millis(1)).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let book = Workflow::new("theatre/book", "1", book).tool(reserve_seat::tool());
    let runtime = LocalRuntime::builder().build()?;

    let begun = Instant::now();
    let run = runtime.start(&book, "Macbeth").await?;
    println!("{}", run.output::<String>().await?); // a seat for Macbeth at try 2
    println!("{}", begun.elapsed() >= BUSY_FOR); // true

    TRIES.store(0, Ordering::Relaxed);
    let run = runtime.start(&book, "Hamlet").await?;
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: sold-out: no seat is left
    println!("{}", TRIES.load(Ordering::Relaxed)); // 1
    Ok(())
}
