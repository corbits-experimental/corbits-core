# Interchange in Rust (spike)

The Interchange protocol, version 0.48.0, written in Rust from the spec
(`.ai/docs/GUIDE.md`, the pages under `.ai/docs/spec/` and the rule records
`bun scripts/spec.ts show <id>` prints), to find out how far the spec and its
language-neutral rows carry another implementation. The crate answers the
shared rows itself, through the runner that judges the TypeScript reference.

## What it answers

From the repository root:

```sh
bun run conformance:spikes rust
```

or, with a testee already built:

```sh
bun packages/protocol/scripts/rows.ts \
  --testee '<testee> rows' \
  --executor '<testee> executor' \
  --conversations '<testee> conversations'
```

Of the corpus's 4,191 rows, 2,855 pass, none fails, and 1,336 are not
served:

| rows                                                        | pass  |
| ----------------------------------------------------------- | ----- |
| pure subjects of the protocol                               | 2,539 |
| replay of a golden log on the executor                      | 28    |
| executor scenarios                                          | 109   |
| conversations: log store 37, inbox 30, lease 28, blobs 22   | 117   |
| conversations: node 54, crypto 8                            | 62    |

`src/bin/testee.rs` is the testee and `src/testee/` its three contracts, over
stdin and stdout. It gives each row to the library and shows what the library
answered; it knows no row and no answer. Four things there are the corpus's
and not the protocol's: the scripted world of a scenario, the modules and
reducers rows name (`src/testee/fixtures.rs`), the faults a conversation asks
for, and `run.replay`'s scripted answers.

What it does not answer, each named in `../unsupported.json`:

| rows | what                                                                    |
| ---- | ----------------------------------------------------------------------- |
| 597  | the SDK's agent and workflow directors                                  |
| 71   | the metered WebAssembly host the SDK runs functions in                  |
| 197  | adapters: model providers, messaging, access, retries                   |
| 299  | the hub's connections, HTTP binding and WebSocket                       |
| 67   | conversations with a client, a runtime, sidecars and driven adapters    |
| 54   | requests between parties, an example's code                             |
| 51   | judging a scenario runner, which only a runner answers                  |

## What is where

| module                                   | what                                                               |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `event`, `wire_shapes`, `name`           | every event kind and wire shape as a closed type, and names        |
| `state`, `readers`, `transition`         | the reducer, what reads its state, and the judge of each event     |
| `codec`, `json`, `sha256`                | the JSON and CBOR codecs, canonical JSON                           |
| `blobs`                                  | values spilled and put back, bytes listed and handed on            |
| `integrity`, `integrity_sha256`          | chained and signed logs                                            |
| `crypto`                                 | Ed25519 and X25519 sealing, on `aws-lc-rs`'s primitives            |
| `director`, `modules`, `executor`        | a director's side, its modules, and what drives it                 |
| `node`                                   | what a node decides, as pure verdicts                              |
| `node::drive`                            | the node over its stores: start, fork, push, serve, settle, erase  |
| `ports`                                  | the stores' interfaces, in memory and (the executor's) over HTTP   |
| `transport`, `frames`, `problems`        | the endpoint rule, the binding's frames and problems, as values    |
| `demo`, `bin/worker.rs`                  | a hand-written director, and a worker that claims runs from a hub  |

## Gaps

- The memory stores are the only ones. Over HTTP the client reaches the
  executor's operations of the log store, lease and inbox, not the blobs, so
  the worker cannot take up a run whose state needs a spilled value.
- The HTTP client speaks JSON only, though the crate has the CBOR codec, and
  there is no WebSocket transport and no server.
- `BlobStore` is synchronous, and its `put`, `get` and `stat` have no way to
  say that the store failed: enough for memory, not for a remote store.
- A node folds a run's log from its start at every operation; it keeps no
  states between them.
- The executor does not linger for inputs before it lets a run go.
- TLS: reqwest is built without a TLS feature, so the worker reaches `http:`
  only. Its `rustls-tls` feature is where `https:`, `ca` and `pin` would plug
  in, in `HttpPorts::new`.

## Build and test

```sh
cargo test                                  # the golden logs, parse, name, transition and
                                            # endpoint rows, every scenario, the node
cargo test -- --ignored                     # with bun: the TypeScript reference agrees on every
                                            # log, state and refusal, and on every log the
                                            # scenarios leave; the worker runs a hub's run
cargo clippy --all-targets -- -D warnings   # clippy::pedantic, see Cargo.toml
cargo fmt --check
```

`.cargo/config.toml` builds for the host, since the repository's own builds
for WebAssembly, so a build is under `target/<host triple>/`.
