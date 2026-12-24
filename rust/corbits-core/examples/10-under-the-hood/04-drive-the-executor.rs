//! What a `LocalRuntime` does for you. An `Executor` takes one run as far as it
//! can go, and returns. The rest is the job of a `Node`: it starts the runs,
//! starts the children that a run asks for, and tells a parent when its child
//! has ended. `serve_duties` does those last two. Here a workflow with one
//! child is driven by hand. `cargo run --example drive-the-executor`

use corbits_core::event::shapes::Trigger;
use corbits_core::event::text::NonEmpty;
use corbits_core::node::start::StartRequest;
use corbits_core::node::Node;
use corbits_core::ports::driven::CancellationToken;
use corbits_core::report::run_report;
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, DirectorName, Executor, Failure, Flow, Name, Stores, Workflow};

const WRITER: DirectorName<String> = DirectorName::new("writer");

async fn pipeline(flow: Flow, about: String) -> Result<String, Failure> {
    flow.child(WRITER, &about).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let writer = Agent::new(WRITER).system_prompt("Write.");
    let workflow = Workflow::new("pipeline", "1", pipeline).child(writer);

    let stores = Stores::in_memory();
    let executor = Executor::builder(Name::new("my-executor")?, stores.clone())
        .director(workflow)
        .inference(Scripted::new(["A short poem."]))
        .build()?;
    let node = Node::new(
        Name::new("my-node")?,
        stores.log,
        stores.lease,
        stores.inbox,
        stores.blobs,
    );
    let stop = CancellationToken::new();

    let trigger = Trigger {
        kind: NonEmpty::new("manual")?,
        payload: json!("a poem"),
    };
    let request = StartRequest::new(Name::new("pipeline")?, trigger);
    let parent = node.start(request, &stop).await?;
    println!("{:?}", executor.run(&parent).await?.status); // Idle

    // The workflow asked for its child and waits for it: start that, and run it.
    let served = node.serve_duties(&parent, None, &stop).await?;
    let child = &served.duties.start[0].run_id;
    println!("{:?}", executor.run(child).await?.status); // Done(Completed)

    // The child has ended: tell the parent, which can then finish.
    node.serve_duties(child, None, &stop).await?;
    println!("{:?}", executor.run(&parent).await?.status); // Done(Completed)

    // This is the report that `runtime.run` gives.
    let state = node.state(&parent, &stop).await?;
    println!("{:?}", run_report(&state, &[&state], false).output); // Some(String("A short poem."))
    Ok(())
}
