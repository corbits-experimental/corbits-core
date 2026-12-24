# corbits-fn

Write a [Corbits Core](https://github.com/corbits-experimental/corbits-core)
function in Rust. A workflow holds one wherever it takes code: a compute step,
a loop's `while` or `carry`, a receive's `where`, or a director's whole
`decide`.

```rust
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Order {
    id: String,
    cents: u64,
}

#[derive(Serialize)]
struct Checked {
    id: String,
    review: bool,
}

fn validate(order: Order) -> Result<Checked, String> {
    if order.cents == 0 {
        return Err(format!("order {} is for nothing", order.id));
    }
    Ok(Checked { review: order.cents > 10_000, id: order.id })
}

fn settles(paid: u64, order: Order) -> bool {
    paid >= order.cents
}

corbits_fn::export!(validate, settles);
```

They stay plain Rust functions: `cargo test` tests them as any others, since
the crate exports nothing on a target other than WebAssembly.

## Start

```sh
cargo new --lib orders
cd orders
cargo add corbits-fn
cargo add serde --features derive
rustup target add wasm32-unknown-unknown
```

Add this to `Cargo.toml`:

```toml
[lib]
# `cdylib` is the WebAssembly library; `rlib` lets `tests/` use the crate too.
crate-type = ["cdylib", "rlib"]

[profile.release]
# A release build wraps a sum that does not fit; with this it fails the call.
overflow-checks = true
# A small module: it is loaded whole.
opt-level = "s"
lto = true
codegen-units = 1
panic = "abort"
strip = true
```

and this, as `.cargo/config.toml`:

```toml
[target.wasm32-unknown-unknown]
rustflags = [
  "-C", "link-arg=--import-memory",
  "-C", "link-arg=--initial-memory=1048576",
  "-C", "link-arg=--max-memory=16777216",
  "-C", "link-arg=-zstack-size=131072",
]
```

These have the library import its memory from the host, with a maximum, as
Core's function ABI asks. Only the crate being built can say so, not a
dependency of it. Without them the host refuses the library: "the library does
not import env.memory".

Write the functions above in `src/lib.rs`, and build:

```sh
cargo build --release --target wasm32-unknown-unknown
```

Load what it built from TypeScript:

```ts
import { readFileSync } from "node:fs";
import { wasm } from "@corbits-experimental/core";

const rules = await wasm(
  readFileSync("target/wasm32-unknown-unknown/release/orders.wasm"),
);
const validate = rules.fn("validate");

validate({ id: "o-1", cents: 12_500 }); // { id: "o-1", review: true }
```

`validate` goes where an arrow function does: `compute(rules.fn("validate"))`.

## A director

A director's `decide` is told what happened and writes down what to do next.
[`director`](https://docs.rs/corbits-fn/latest/corbits_fn/director/) has its
types, which read as those of `corbits-core` do:

```rust
use corbits_fn::director::{Arguments, Draft, Failure, On};
use serde::{Deserialize, Serialize};

/// What the tool `stock_level` takes.
#[derive(Serialize, Deserialize)]
struct StockLevel {
    sku: String,
}

impl Arguments for StockLevel {
    type Output = Stock;
    const NAME: &'static str = "stock_level";
}

#[derive(Deserialize)]
struct Stock {
    units: u32,
}

fn decide(run: &mut Draft) -> Result<(), Failure> {
    match run.on() {
        On::Started => {
            let order: StockLevel = run.input()?;
            run.call(order);
        }
        On::ToolReply(StockLevel::NAME, reply) => {
            let stock = reply.read(StockLevel::TOOL)?;
            run.complete(stock.units);
        }
        _ => {}
    }
    Ok(())
}

corbits_fn::export!(decide);
```

`?` on a tool's reply ends the run with the tool's own failure, under its
code. `Err(Failure::new("out-of-stock", "no lamps"))` ends it under one of
yours. An error of words alone, and a panic, end it as `director-error`.

`defineDirector({ id, decide: rules.fn("decide"), tools })` makes a director of
it.

## What to know

- A function is pure: it has no clock, network or files, and keeps nothing
  between calls.
- It is no `async fn`. It takes up to six arguments, each `Deserialize` and owned, and answers a
  `Serialize` value, or a `Result` of one whose error is `Display`.
- An `Err` or a panic fails the call, and the host reports its message. Only a
  director's `Err` under a code is more: the run fails with it.
- The host's numbers are doubles. Pass an integer past 2^53 as text: a
  director's command refuses one, and a plain answer is rounded.
- Some names are taken, and `export!` refuses them: `alloc` and
  `trap_message`, which are the ABI's own, names that begin `corbits_`, and
  those of C's maths and memory functions, such as `pow` and `round`.
- For WebAssembly the crate sets the global allocator, one that never frees,
  since an instance answers one call and is dropped. A library that uses
  `corbits-fn` cannot set another. A call that needs more than `--max-memory`
  in all, 16 MiB above, fails with "out of memory".
