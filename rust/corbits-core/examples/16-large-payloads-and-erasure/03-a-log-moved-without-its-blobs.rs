//! A log copied to other stores without its blobs does not run on what is
//! missing. The run is left as it is, the runtime names each value it lacks,
//! and nothing is written. Once the blobs follow, the same run goes on.
//! `cargo run --example a-log-moved-without-its-blobs`

use std::num::NonZeroU64;
use std::sync::Arc;

use corbits_core::blobs::store::{BlobPart, BlobStore, BlobWriter, MemoryBlobs};
use corbits_core::event::{Event, Name};
use corbits_core::ports::{
    AcquireRequest, AcquireResult, AppendRequest, ReadRequest, ReleaseRequest,
};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, Id, LocalRuntime, RuntimeError, Stores};

/// Stores that keep every value in a blob, so the log alone holds no words.
fn stores(blobs: &Arc<MemoryBlobs>) -> Stores {
    let mut stores = Stores::in_memory();
    stores.blobs = Some(blobs.clone());
    stores.spill_over(0)
}

/// To append to a log takes the run's lease, as an executor would hold it.
async fn copy_log(id: &Id, from: &Stores, to: &Stores) -> Result<(), Box<dyn std::error::Error>> {
    let events = from.log.read(ReadRequest::new(id.clone())).await?;
    let events = events.into_iter().map(|event| event.event).collect();
    let mover: Name = "mover".try_into()?;
    let ttl = NonZeroU64::new(5_000).ok_or("not 0")?;
    let asked = AcquireRequest::new(id.clone(), mover, ttl);
    let AcquireResult::Acquired { lease, .. } = to.lease.acquire(asked).await? else {
        return Err("the run is busy".into());
    };
    let append = AppendRequest::new(id.clone(), lease, 0, events);
    to.log.append(append).await?.into_result()?;
    let release = ReleaseRequest::new(id.clone(), lease);
    to.lease.release(release).await?;
    Ok(())
}

/// Each blob as it is stored, its salt first, so it keeps the name that the log
/// knows it by.
async fn copy_blobs(
    log: &[Event],
    from: &MemoryBlobs,
    to: &MemoryBlobs,
) -> Result<(), Box<dyn std::error::Error>> {
    for event in log {
        for entry in event.blobs.iter().flatten() {
            let held = from.get(&event.run_id, &entry.blob, BlobPart::Stored);
            let held = held.await?.ok_or("the first store has it")?;
            let mut writer = BlobWriter::restoring(Some(held.size));
            writer.write(&held.bytes)?;
            to.commit(&event.run_id, writer)?;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let clerk = Agent::new("clerk")
        .system_prompt("Book rooms. Be brief.")
        .conversation();
    let (here_blobs, there_blobs) = (Arc::default(), Arc::default());
    let here = stores(&here_blobs);
    let runtime = LocalRuntime::builder()
        .stores(here.clone())
        .inference(Scripted::new(["Noted: a room for Friday."]))
        .build()?;
    let run = runtime.start(&clerk, "Book a room for Friday.").await?;
    let id = run.id().clone();
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Noted: a room for Friday.
    runtime.shutdown().await;

    // Only the log goes. The run is not driven there, and says what is missing.
    let there = stores(&there_blobs);
    copy_log(&id, &here, &there).await?;
    let runtime = LocalRuntime::builder()
        .stores(there.clone())
        .director(clerk)
        .inference(Scripted::new(["3 pm, then.", "Booked for four."]))
        .build()?;
    let run = runtime.open(&id).await?;
    run.send("Make it 3 pm.").await?;
    if let Err(RuntimeError::Refused(why)) = run.settled().await {
        println!("{}", why.code().unwrap_or_default()); // blobs-absent
        println!("{}", why.message.contains("seq 1 /trigger/payload sha256-")); // true
    }
    let copied = there.log.read(ReadRequest::new(id.clone())).await?;
    println!("{}", copied.len()); // 7

    // The blobs follow, and the next message has the run go on from where it was.
    copy_blobs(&copied, &here_blobs, &there_blobs).await?;
    run.send("There are four of us.").await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Booked for four.
    Ok(())
}
