//! A run keeps what it needs in three stores: the log holds its events, the
//! lease says which process may work on it now, and the inbox holds what was
//! sent to it and is not in the log yet. Each is a trait, and any of each will
//! do. This log notes every event in a file as well, and leaves the rest to
//! the one it wraps. `check_stores` asks stores of yours for each promise that
//! a runtime needs kept. `cargo run --example stores-of-your-own`

use std::fs::{self, File};
use std::io::Write;
use std::sync::Mutex;

use corbits_core::event::Event;
use corbits_core::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use corbits_core::ports::{
    AppendRequest, AppendResult, ListRunsRequest, LogStore, NodeLog, PortCall, PortError,
    ReadRequest, RunsPage,
};
use corbits_core::testing::Scripted;
use corbits_core::time::system_clock;
use corbits_core::{async_trait, Agent, Id, LocalRuntime, Stores};

/// A log whose every event is noted in a file too, twice where an append is
/// sent again.
struct Audited<L> {
    log: L,
    file: Mutex<File>,
}

#[async_trait]
impl<L: LogStore> LogStore for Audited<L> {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        let events = req.events.clone();
        let answer = self.log.append(req).await?;
        if matches!(answer, AppendResult::Ok { .. }) {
            let mut file = self.file.lock().unwrap();
            for event in events {
                writeln!(file, "{} {}", event.run_id, event.kind())
                    .map_err(|why| PortError::new("the audit file").with_source(why))?;
            }
        }
        Ok(answer)
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.log.read(req).await
    }
}

#[async_trait]
impl<L: NodeLog> NodeLog for Audited<L> {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.log.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.log.delete(run_id).await
    }
}

fn stores(file: File) -> Stores {
    let log = Audited {
        log: MemoryLogStore::new(),
        file: Mutex::new(file),
    };
    let clock = system_clock();
    Stores::new(
        log,
        MemoryLease::new(clock.clone()),
        MemoryInbox::new(clock),
    )
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::temp_dir().join(format!("audit-{}.txt", std::process::id()));
    let agent = Agent::new("greeter").system_prompt("Be brief.");
    let runtime = LocalRuntime::builder()
        .stores(stores(File::create(&path)?))
        .inference(Scripted::new(["Hello!"]))
        .build()?;
    let run = runtime.start(&agent, "hi").run_id("run-1").await?;
    run.ended().await?;

    let audit = fs::read_to_string(&path)?;
    fs::remove_file(&path)?;
    println!("{}", audit.trim_end());
    // run-1 run.started
    // run-1 director.resolved
    // run-1 turn.appended
    // run-1 intent.inference.complete
    // run-1 outcome.inference.complete
    // run-1 turn.appended
    // run-1 usage.recorded
    // run-1 run.completed
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::check_stores;

    use super::*;

    #[tokio::test]
    async fn an_audited_log_keeps_every_promise() {
        let path = std::env::temp_dir().join(format!("audit-test-{}.txt", std::process::id()));
        let shared = stores(File::create(&path).unwrap());
        // Each answer is what a process that starts would open: the same data.
        check_stores(|| async { shared.clone() }).await;
        fs::remove_file(&path).unwrap();
    }
}
