# corbits-core

Corbits Core runs agents and workflows that outlive the process they run in.
A run is an append-only log of events. A **director**, a pure function, reads
the state those events fold to and answers with commands: append a decision,
call a port, complete. An **executor** carries them out under a lease, writes
each call down before it makes it, and can leave a run at any point for
another executor to take up from its log. A **node** starts runs, takes their
inputs, and ends them.

This crate is that protocol in Rust, version 0.48.0, event format 1: the
events and their rules, the executor, the node, stores in memory, and a client
of a hub over HTTP. It is held to the same language-neutral conformance rows
as the TypeScript reference.

## Install

```sh
cargo add corbits-core
cargo add serde --features derive
cargo add tokio --features macros,rt-multi-thread
cargo add tokio --dev --features test-util # to test what waits, with the time paused
```

It needs Rust 1.88 or later, and a C compiler, for `aws-lc-rs`.

## An agent with a tool

```rust
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, Agent, LocalRuntime, Shaped, Tool};
use serde::Deserialize;

#[derive(Deserialize, Shaped)]
struct Place {
    /// The city, in English.
    city: String,
}

async fn weather(place: Place) -> Result<String, std::io::Error> {
    Ok(format!("{}: snow, -3 C", place.city))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("forecast")
        .system_prompt("Answer in one line.")
        .tool(Tool::new("weather", "The weather in a city now.", weather));

    // A model that says what it is told to, so this runs offline: a real one
    // is an adapter of its provider.
    let model = Scripted::new([
        call_tool("weather", json!({ "city": "Oslo" })),
        say("Snow in Oslo, -3 C."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let report = runtime.run(&agent, "What is the weather in Oslo?").await?;
    println!("{}", report.reply.unwrap_or_default());
    Ok(())
}
```

`Scripted` plays the model, so this runs offline. For a real one, implement
[`Inference`](ports::driven::Inference), one `async` method, and give that to
`inference`.

- `Agent` is the loop: it asks the model, runs the tools it calls, tells it
  what failed, and asks again. `.conversation()` keeps a run open for the next
  message, `run.send("Hello")`. To say who wrote one, make it yourself:
  `InboundMessage::from("Hello")`, and set its `from`. `run.attach(bytes, type)`
  puts an image in the run's blobs, for a message or an answer to name.
- `Tool` checks a call's arguments against its shape before your function sees
  them. An `Err` goes to the model as the tool's error. `#[tool]` on a function
  makes one, its doc comment the description.
- `LocalRuntime` keeps the log and drives every run in the background. Give it
  `stores` that outlive the process, and the next process goes on with
  `open(run_id)`. `run.events()` gives a run's log. A model's words are not
  streamed: a reply is one event.

What a tool works on, a database's pool or a client, no model sends. Mark that
argument `#[with]`, and give it when you make the tool:

```rust
use std::sync::Arc;
use corbits_core::{tool, Agent};

struct Stations(Vec<(&'static str, i32)>);

/// The weather in a city now.
#[tool]
async fn weather(
    #[with] stations: Arc<Stations>,
    /// The city, in English.
    city: String,
) -> Result<String, String> {
    let station = stations.0.iter().find(|(at, _)| *at == city);
    let (_, celsius) = station.ok_or(format!("no station in {city}"))?;
    Ok(format!("{city}: {celsius} C"))
}

let stations = Arc::new(Stations(vec![("Oslo", -3)]));
let agent = Agent::new("forecast").tool(weather::tool(stations));
# let _ = agent;
```

## Wait for a person

A tool marked `.needs_approval()` opens a **gate** before it runs: the run
rests, for days if need be, until someone answers.

```rust
use corbits_core::{Agent, GateAnswer, LocalRuntime, RunReport, RuntimeError};

async fn refund(runtime: &LocalRuntime, agent: &Agent) -> Result<RunReport, RuntimeError> {
    let run = runtime.start(agent, "Refund order 7.").await?;
    let gate = run.gate("refund").await?; // the tool's, once it is open
    let call = gate.call.as_ref().expect("a tool asks");
    let euros = call.arguments["euros"].as_u64();
    let answer = if euros.is_some_and(|euros| euros <= 100) {
        GateAnswer::approved()
    } else {
        GateAnswer::denied("too much for me to approve")
    };
    run.answer(&gate, answer).await?;
    run.settled().await
}
```

`gate.call` is the call the model made, by its name and arguments: show it to
whoever decides. When the model makes several calls of one tool at once, each
has a gate, and `run.gate` gives the oldest that is open.

## Write a workflow

Steps that follow one another are an `async fn`. Every await of its `Flow` is
a step in the run's log: a process that takes the run over runs the function
again, and what the log holds answers at once.

```rust
use std::time::Duration;

use corbits_core::workflow::Given;
use corbits_core::{tool, Failure, Flow, Gate, Workflow};

const DAY: Duration = Duration::from_secs(86_400);

/// Sets the goods aside.
#[tool]
fn reserve(item: String) -> String {
    format!("shelf of {item}")
}

/// Puts them back, from their shelf where one is known.
#[tool]
fn release(item: String, shelf: Given<String>) {
    match shelf.known() {
        Some(shelf) => println!("released {item} from the {shelf}"),
        None => println!("looked for {item}"),
    }
}

async fn order(flow: Flow, item: String) -> Result<String, Failure> {
    let shelf = flow
        .call(reserve { item: item.clone() })
        .undo(|shelf| release { item, shelf }) // told what `reserve` gave
        .await?;
    flow.ask(Gate::approval("manager")).timeout(DAY).approved().await?;
    Ok(shelf)
}

fn orders() -> Workflow {
    Workflow::new("shop/order", "1", order).tools([reserve::tool(), release::tool()])
}

// A test of it runs no tool and no runtime, and waits for nobody:
use corbits_core::{testing::TestRun, GateAnswer};

let mut run = TestRun::start(orders(), "lamp");
run.tool_replies(reserve::TOOL, "shelf 1".to_string());
run.answer("manager", GateAnswer::denied("no"));
assert_eq!(run.tool_calls()[0].arguments["shelf"], "shelf 1"); // it is released
run.tool_replies(release::TOOL, ());
assert_eq!(run.output::<String>().unwrap_err().code(), Some("denied"));
```

- `#[tool]` keeps the function and adds a struct of its arguments, by the same
  name. `flow.call(reserve { item })` has the run call it.
- A workflow that fails undoes what it did, last step first. So does one that
  is stopped, `run.stop("sold out")`. A cancel ends a run at once and undoes
  nothing: `workflow::Reading::of(&events)?.owed` says what it left. `doubted`
  there names the steps nobody knows of whether they were done, and `unread`
  those this release cannot read.
- An undo is a call, an op or a child, and is kept in the log, so it is made
  even by code that no longer has the step. Give the workflow the undo's tool
  with the step's own: a step whose undo has none is not made, and fails as
  `not-carried`. Keep it as long as runs last that may need it: an undo whose
  tool is gone fails, and what it left is in `run.standing()`. It may be made twice, as when a
  process died during the first: write it so that this does no harm. It is
  told what its step gave as a `Given`, to hand on whole as one argument: that
  is unknown when nobody knows whether the step was done. It is tried 10 times
  where it does not say: `|shelf| flow.call(release { item, shelf }).retry(2, wait)`
  does.
- `.approved()` fails as `denied` with what the person said where that is no,
  and `.read::<T>()` reads an answer as a `T`. A gate awaited without them
  gives the whole answer, and a denial is one.
- To go on without a step, have it undone there and then: take
  `let handle = step.handle()` before you await the step, and
  `flow.undo(&handle).await?` after. It is made once, whoever asks.
- `.retry(3, wait)` tries again, after twice the wait each time and no more
  than `.longest(wait)`. `.timeout(limit)` gives up on an attempt.
- A tool that answers a `Failure` can say that another try is no use,
  `Failure::new("sold-out", "none left").with_retryable(false)`, or how long to
  wait before it, `.with_retry_after(wait)`. A retry heeds both.
- When a process dies during a call, or the call runs out of time, nobody
  knows what it did. It is made again only if you say `.idempotent()`, as when
  it is told an order's id that its tool knows a repeat by. A prompt is
  idempotent by itself, and so is an op its module declares so.
- A child still at work when its parent fails or is stopped is asked to stop.
  It undoes what it did, and its parent waits for that before it undoes its
  own. One let go while its parent goes on is cancelled, which undoes nothing:
  give it an undo.
- A module is given with `.module(..)` and a child with `.child(..)`. A step
  that needs one the workflow was not given is never begun, and fails with the
  code `workflow::NOT_CARRIED`. One whose module does not take what the op is
  handed fails with `workflow::INVALID_ARGUMENTS`. A step the log of the run
  already holds goes on under code without them, and gives what it gave: only a
  new attempt or an undo that needs one fails.
- `flow.child(TRIP, &input).await?` runs another workflow or agent as a step.
  `TRIP` is its `DirectorName<I, O>`, `Workflow::new(TRIP, "1", trip)` makes
  the workflow by it, and `run.child("trip")` opens the run the step started.
- `tokio::try_join!` and `workflow::at_most` do steps at once.
  `workflow::race(one, other)` goes on with the first and lets go of the other,
  and `flow.within(limit, steps)` gives several steps one deadline.
- `flow.message()`, `flow.signal(NAME)` and `flow.receive(INPUT)` wait for what a
  caller sends by `run.send`, `run.signal` and `run.send_input`. What comes early
  is kept.
- A second step of one name is `reserve-2` in the log. `.named("spare")` gives it
  a name of its own.
- The function's future must be `Send`: hold an `Arc` and not an `Rc` across
  an `.await`. The compiler names what is not, and where.
- The function is run again from its start whenever it was not kept since the
  last decision, so it may depend on its input and its awaits alone: no clock
  but `flow.now()`, no random number, no `HashMap` order. A `TestRun` runs
  each decision twice and tells.
- Raise the version when you change what it awaits or what it hands a step, and
  give the last one to the runtime as `previous` while its runs last. Nothing
  else notices: a tool described anew leaves the version what it was. A run
  that no code fits is parked at a gate, not guessed at:
  `workflow::is_parked_at` tells it from yours. Hold the version it last went
  on under as `previous`, and it goes back to that at the next thing that comes
  for it. A test can tell before a deploy: `orders().fits(&state)` says whether
  the saved log of a run fits the code, and what differs. See
  [before and after a deploy](#before-and-after-a-deploy).
- The log is in the format every Corbits Core writes, so an engine in another
  language with the same function can take a run over.

## Operating

A web server or a command for whoever looks after the runs holds none of their
code. `Runs` is every run of some stores, by the name of its director:

```rust
use std::time::Duration;

use corbits_core::{DirectorName, Failure, Flow, Gate, GateAnswer};
use corbits_core::{LocalRuntime, Runs, RuntimeError, Stores, Workflow};

/// What both processes know of the workflow.
const ORDER: DirectorName<String, bool> = DirectorName::new("shop/order");

async fn order(flow: Flow, _item: String) -> Result<bool, Failure> {
    Ok(flow.ask(Gate::approval("manager")).await?.is_approved())
}

/// The process that does the work.
fn worker(stores: Stores) -> Result<LocalRuntime, corbits_core::BuildError> {
    LocalRuntime::builder()
        .stores(stores)
        .director(Workflow::new(ORDER, "1", order))
        .name("worker-7") // its leases say so
        .concurrency(50)
        .drain(Duration::from_secs(20)) // what `shutdown` waits
        .on_event(|event| println!("{}: {event}", event.run_id))
        .on_problem(|run_id, why| eprintln!("{run_id:?}: {why}"))
        .build()
}

/// The process that serves people.
async fn approve(runs: &Runs, item: &str) -> Result<bool, RuntimeError> {
    let run = runs.start(ORDER, item).run_id("order-7").await?;
    let gate = run.gate("manager").await?; // whatever else the run does
    run.answer(&gate, GateAnswer::approved()).await?;
    run.output().await
}
# #[tokio::main(flavor = "current_thread")]
# async fn main() -> Result<(), Box<dyn std::error::Error>> {
# let stores = Stores::in_memory();
# let _worker = worker(stores.clone())?;
# assert!(approve(&Runs::over(stores), "lamp").await?);
# Ok(()) }
```

- `run.standing().await?` says where a run stands, of any director in any
  language: at which step, for what, since when, after which failure, and who
  works on it. Print it:

  ```text
  b-1  travel/trip  running for 4 h 5 min
    waits at charge, attempt 2, for tool charge, 12 s; before: card-busy: try later
    held by worker-7
  b-2  travel/trip  not taken: no worker has had it for 6 min
  ```

  `runs.live()` gives every run that has not ended, and `Standing::of(&events)`
  reads a log that was saved.

- `run.follow(after)` gives a run's events as they come, whichever process
  writes them. Keep the last `event.seq` and go on after it: each is told once.
- `run.gate(name)` fails when the gate cannot come, and says what the run asks
  in its place. `gate.name()` is that name, to show it by. Of a run that no
  worker ever took, what waits for it fails after 30 seconds as
  `RuntimeError::Unresolved`, and of one whose workers are gone while it has
  work, as `RuntimeError::Unheld`.
- `run.cancel("why")` ends a run whether or not anyone works on it: one that no
  worker takes is ended after 5 seconds, by any runtime of its stores or by the
  process that asked. So a command awaits `run.ended()` before it exits, and
  before it removes the run. `run.stop("why")` undoes first, so it waits for a
  worker that holds the workflow.
- `serving.director(version)` keeps the version before it for the runs under
  it. `serving.replace(version)` does not: they move to the new one, and those
  it does not fit are parked. Hold the version such a run last went on under
  again, on each process that works on it, and `run.resume()` has it go back to
  that at once.
- `on_problem` hears of each run that fails, and at which step: `failed at step
charge: card-declined: no money on it`. Of an undo that failed too, it says which
  step stands and why: `not undone: hold (shut: the store is shut)`.
- A `Worker` of a hub has `concurrency`, `drain`, `on_event` and `on_problem`
  too. The hub names it, by its token.

### Before and after a deploy

```rust
use corbits_core::workflow::is_parked_at;
use corbits_core::{LocalRuntime, Run, Runs, RuntimeError, Workflow};

/// Before: which live runs could the new version not go on with?
async fn check(runs: &Runs, version: &Workflow) -> Result<(), RuntimeError> {
    for (run, misfit) in runs.misfits(version).await? {
        println!("{}: {misfit}", run.id());
        // o-2: the workflow now begins step reserve where the log has step director
    }
    Ok(())
}

/// After: a run that no code fits waits at a gate of its own.
async fn is_parked(run: &Run) -> Result<bool, RuntimeError> {
    let gates = run.report().await?.gates;
    Ok(gates.iter().any(|gate| is_parked_at(&gate.gate_id)))
}

/// Once the version that they last went on under is held again, as `previous`.
async fn mend(runtime: &LocalRuntime) -> Result<(), RuntimeError> {
    for run in runtime.runs().live().await? {
        if is_parked(&run).await? {
            run.resume().await?;
        }
    }
    Ok(())
}
```

`runtime.misfits()` names those of all that the runtime holds, after a deploy.

## Workflows that are data

When Rust knows the steps and runs them itself, write the async function above.
When the steps are to be stored, sent, drawn, changed or run by a program in
another language, or are made from settings, make a `WorkflowDocument` with a
`DocumentBuilder`. `add` takes a step and gives what stands for its result, and
a field of that is handed to a later step:

```rust
use std::time::Duration;

use corbits_core::document::{call, race, wait, DocumentBuilder, InvalidDocument, Later};
use corbits_core::{json, tool, Failure, Shaped, ToolAnswer, WorkflowDocument};
use serde::{Deserialize, Serialize};

const SECOND: Duration = Duration::from_secs(1);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Serialize, Deserialize, Shaped)]
struct Order { id: String, item: String, cents: u32 }

#[derive(Serialize, Deserialize, Shaped)]
struct Payment { number: String }

/// Sets the goods aside, and answers their shelf.
#[tool]
fn reserve(order: String, item: String) -> String { format!("{item} of {order}") }

/// Puts the goods back.
#[tool]
fn release(shelf: String, why: Option<String>) {}

/// Asks the manager, who answers `yes` or `no` when they have the time.
#[tool]
fn ask_manager(order: String, cents: u32) -> ToolAnswer {
    ToolAnswer::ask(json!({ "order": order, "cents": cents }))
}

/// Charges the card.
#[tool]
fn charge(order: String, cents: u32) -> Result<Payment, Failure> {
    Ok(Payment { number: format!("R-{order}") })
}

fn order() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("shop/order");
    let order: Later<Order> = doc.input();

    let goods = call!(reserve { order: order.id, item: order.item });
    let shelf = doc.add("shelf", goods.retry(3, SECOND));

    let manager = call!(ask_manager { order: order.id, cents: order.cents });
    let answer = race().racer("manager", manager).racer("nobody", wait(DAY));
    let yes = doc.add("answer", answer).output.equals("yes");

    let paid = call!(charge { order: order.id, cents: order.cents })
        .when(&yes)
        .retry(3, 10 * SECOND)
        .timeout(30 * SECOND)
        .compensate_with("release", |failed| {
            call!(release { shelf: shelf, why: failed.message })
        });
    let paid = doc.add("paid", paid);

    let let_go = call!(release { shelf: shelf, why: None });
    doc.add("let_go", let_go.when(yes.not()));

    doc.output(paid.number.or("not approved"));
    doc.build() // every mistake, each at its step
}
# order().unwrap();
```

- A step begins as soon as all that it reads is there, so two that read nothing
  of each other run at once, in whatever order they are written.
  `.after(&step)` has one wait for another.
- `call!` checks each argument against the tool's own when your program is
  compiled. `order.id` there is no text but where a run will find it, so
  nothing can compute with it: a `compute` step does, by a function's name.
- What a step under a `when` gives may be missing, so it is read by `.or(..)`,
  or as an `Option` by `.optional()`.
- A child may run in another process of the same stores: load the document with
  `Registry::director_elsewhere`, name its workers with `.pool(..)`, bound its
  wait for one with `.schedule_to_start(..)`, and wait for the run by `Runs`.
- `DocumentBuilder::from(&stored)` changes a document that was stored.
- Four things a document has and the async function has not: a `send` through
  the messaging port, a child that its own process does not hold, a pool for a
  child to run in, and a bound on its wait to be started.
- The document is JSON, `document.to_string()`, and a worker in TypeScript runs
  it as this program does.

One that comes from outside your program, from a user, a database or a model,
is read and loaded. So is one that was just made:

```rust
use corbits_core::document::Registry;
use corbits_core::{tool, Failure, WorkflowDocument};

/// Sets the goods aside.
#[tool]
async fn reserve(sku: String) -> Result<String, Failure> { Ok(format!("R-{sku}")) }

fn load(stored: &str) -> Result<(), Box<dyn std::error::Error>> {
    let document: WorkflowDocument = stored.parse()?; // what is wrong, and where
    let registry = Registry::new().tool(reserve::tool());
    for need in registry.missing(&document) {
        println!("missing: {need}");
    }
    let order = registry.load(&document)?; // a director, as any other
    # let _ = order;
    Ok(())
}
# load(r#"{ "id": "order", "steps": { "reserve": { "tool": "reserve" } } }"#).unwrap();
```

`registry.notes(&document)` tells what may not be meant: a note that `is_hint()`
is worth a look, and any other is a mistake. `old.changes(&new)` tells what an
edit did, and `document.to_mermaid()` draws it. One kept beside the code is
`include_workflow_document!("order.json")`, checked by the compiler. See the
module `document`.

A document that changed is another version by itself: nobody raises a number. A
runtime and a worker learn it while they run, and keep the version it replaces
for the runs under it, until you `forget` that:

```rust
use corbits_core::document::LoadedDocument;
use corbits_core::{BuildError, Serving};

/// `serving` is `runtime.serving()` or `worker.serving()`.
fn saved(serving: &Serving, version: LoadedDocument) -> Result<(), BuildError> {
    serving.director(version)
}
```

A run whose version nobody holds goes on under the new one, and nobody is
asked: changed prompts, tools and functions go on with the new code. Only the
steps are judged. Where the run did a step the new version has not, or is in one
that is of another kind there, it is parked at a gate `workflow-changed-<k>`.
It is freed as a workflow's is, by the version it last went on under. Or a
person approves the gate, and it goes on under the new steps; and a new version
that says `order.takes_over([old_hash])` asks nobody.

## Write a director

What is no sequence is a function of what the run is told next:

```rust
use corbits_core::{DirectorError, DirectorFn, Draft, Gate, On};

fn approval(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => run.open_gate(Gate::approval("manager")),
        On::Answer(gate, answer) => {
            run.close_gate(gate);
            run.complete(answer.is_approved());
        }
        _ => {}
    }
    Ok(())
}

let approval = DirectorFn::new("shop/approval", "1", approval);
# use corbits_core::testing::TestRun;
# use corbits_core::GateAnswer;
let mut run = TestRun::start(approval, "an order");
run.answer("manager", GateAnswer::approved());
assert_eq!(run.output(), Ok(true));
```

Write a workflow for a sequence, and a director for a loop that is told many
kinds of thing in any order. Implement `Director` for a type of your own when
what it carries is known only to the type.

## Examples

The folder `examples` has a chapter for each part of this page, and its
`README.md` says what each example teaches. Every one runs offline but the two
workers. Start with `cargo run --example hello`, or with a larger program:

| example            | what it shows                                            |
| ------------------ | -------------------------------------------------------- |
| `chat`             | a conversation, and a refund once a person approved it   |
| `approval`         | a workflow that waits for a person, and its tests        |
| `order-saga`       | seven steps with retries, deadlines and undos            |
| `planner`          | models, agents that write at once, a review and a person |
| `host`             | a service with a run per customer                        |
| `document-built`   | the order above, made as data, run and drawn             |
| `document-service` | workflows that users store, change and run               |
| `worker`           | an executor that claims its runs from a hub over HTTP    |

## Ports

A `LocalRuntime` reaches the world by three traits of `ports::driven`, each of
one `async` method, and that module holds every type the method names:

| trait       | given by         | what it does                          | example                 |
| ----------- | ---------------- | ------------------------------------- | ----------------------- |
| `Inference` | `.inference(..)` | asks a model                          | `a-model-of-your-own`   |
| `Access`    | `.access(..)`    | says who may do what                  | `an-access-policy`      |
| `Messaging` | `.messaging(..)` | delivers what a document's step sends | `tell-someone-document` |

An async workflow sends a message by a tool.

## Features

| feature | default | what it adds                                                 |
| ------- | ------- | ------------------------------------------------------------ |
| `http`  | yes     | `ports::http`: a hub's log, lease, inbox and blobs over HTTP |

It also turns on two features of `serde_json`, which cargo then turns on for
every crate of your program. `float_roundtrip` reads a double as the one that
was written. `preserve_order` keeps the keys of a `serde_json::Map` in the
order they were inserted, where they were sorted before. Two things follow for
your own code: text made of a `Value` no longer has sorted keys, so sort them
(`Value::sort_all_objects`) before you hash or compare it, and `Map::remove`
moves the last key to the place of the one removed, so use `shift_remove`.

## What is where

| module                          | what                                                              |
| ------------------------------- | ----------------------------------------------------------------- |
| `event`, `name`, `time`         | every kind of event as a closed type, and names and times         |
| `agent`, `tool`, `local`        | an agent, its tools, and the runtime that runs them here          |
| `workflow`, `document`          | workflows that are an `async fn`, and those that are data         |
| `testing`                       | a scripted model, a test clock, and a run of a director alone     |
| `state`, `readers`, `report`    | the reducer, its state, and what is read from it                  |
| `transition`                    | whether an event may follow a state                               |
| `director`, `modules`           | what an author of runs implements                                 |
| `executor`                      | takes a run as far as it goes                                     |
| `node`, `node::drive`           | what a node decides, and the node that does it over its stores    |
| `ports`                         | the stores' and driven ports' interfaces, in memory and over HTTP |
| `blobs`                         | bytes and large values kept beside the log                        |
| `integrity`, `integrity_sha256` | logs whose events are chained and signed                          |
| `crypto`                        | Ed25519 signatures and sealing to an X25519 key                   |
| `codec`, `json`, `transport`    | the wire: JSON, canonical JSON, CBOR, the endpoint rule           |

## What it does not do

- It has no store that outlives the process. For a durable run, implement the
  traits in `ports` over your own storage, and have `testing::check_stores` ask
  them what a runtime relies on. Or run a hub and use `ports::http`.
- An `Agent` keeps its whole conversation: it is not compacted, and one the model
  finds too long fails the run as `context-overflow`. A director around the agent
  can put a summary in the place of old turns: the example `compaction`.
- An `Agent` cannot offer another agent or a workflow as a tool, with a child
  run to it, nor an op of a module. A tool's function can start a run and answer with its output: the
  example `an-agent-as-a-tool`, which says what that is not. A workflow has
  children, `flow.child(..)`.
- It speaks no MCP: a tool of a server is a `Tool` whose function calls it.
- It has no hub or HTTP server, no adapters for model providers or messaging,
  and no WebAssembly: a document's functions are Rust, or a `FunctionLibrary`.
- `ports::http` is an executor's client only. It speaks JSON over HTTP, not
  CBOR or WebSocket.
- Nothing seals a log unless you ask: `Stores::sealed_by`. A `LocalRuntime`
  moves what is over 16 KiB out of its log by itself, and `Stores::spill_over`
  sets another bound.
- An executor and a node in one process do not know of each other. After the
  node erases or deletes a run, call `Executor::forget` with its id, so no
  value of it stays in memory.

The API may change between 0.x versions.
