//! Media travels beside a run, never inside its log. The bytes are put in the
//! run's blobs before it starts, and its input names them: a blob, its media
//! type and its size. So the log stays small however large the image is. A model
//! adapter reads the bytes by `context.bytes` when it is called; any other
//! reader asks for a range of them. `cargo run --example an-image-through-a-run`

use corbits_core::blobs::store::{BlobPart, ByteRange};
use corbits_core::event::shapes::{ContentBlock, MediaSource};
use corbits_core::json::jcs_bytes;
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, Id, LocalRuntime, Stores};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut photo = vec![0x80; 1_000_000];
    photo[..4].copy_from_slice(b"\x89PNG");

    let stores = Stores::in_memory();
    let id: Id = "look-1".try_into()?;
    let source = stores.attach(&id, &photo, "image/png").await?;
    let image = ContentBlock::image(source.clone());

    let runtime = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new(["A grey square."]))
        .build()?;
    let looker = Agent::new("looker").system_prompt("Describe it.");
    let run = runtime.start(&looker, [image]).run_id(id.as_str()).await?;
    println!("{}", run.ended().await?.reply.unwrap_or_default()); // A grey square.

    // The turn the model was shown names the image; the log never held it.
    let state = run.state().await?;
    let shown = &state.conversation[0].turn.content[0];
    println!("{}", *shown == ContentBlock::image(source.clone())); // true
    let MediaSource::Blob { blob, size, .. } = source else {
        return Err("attached bytes are a blob".into());
    };
    println!("{size}"); // 1000000
    println!("{}", jcs_bytes(&json!(run.events().await?)) < 10_000); // true

    // The first four bytes, read without the rest.
    let (offset, length) = (0, 4);
    let head = BlobPart::Range(ByteRange { offset, length });
    let blobs = stores.blobs.ok_or("in memory there are blobs")?;
    let head = blobs.get(&id, &blob, head).await?;
    println!("{:?}", head.ok_or("it is kept")?.bytes); // [137, 80, 78, 71]
    Ok(())
}
