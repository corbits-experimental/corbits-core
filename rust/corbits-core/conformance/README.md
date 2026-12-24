# corbits-core-conformance

What holds `corbits-core` to the protocol: a testee that answers the shared,
language-neutral conformance rows with the library, and the tests that read
the same corpus. It is not published.

## The rows

From the repository root:

```sh
bun run conformance:spikes rust
```

builds the testee and asks it every row through the runner that judges the
TypeScript reference. Of the corpus's 4,467 rows 3,423 pass, none fails, and
1,044 are out of scope: the SDK's agents and its WebAssembly host, the
adapters, the hub, its client and the runtime, requests between parties, and
judging a scenario runner. `spikes/unsupported.json` names those families,
and a row skipped that it does not name fails the check. The durable functions
of `durable/` run as a `Workflow` that is written with the public API
(`src/durable/program.rs`), but that a program names a step to undo by its id.

With a testee already built:

```sh
bun packages/protocol/scripts/rows.ts \
  --testee '<testee> rows' \
  --executor '<testee> executor' \
  --conversations '<testee> conversations'
```

## The testee

`testee rows|executor|conversations` reads one JSON request a line on stdin
and writes one answer a line on stdout. It gives each row to the library and
shows what the library answered; it knows no row and no expected answer.

| mode            | source          | what it answers                                                        |
| --------------- | --------------- | ---------------------------------------------------------------------- |
| `rows`          | `src/rows.rs`   | pure subjects, one function each                                       |
| `executor`      | `src/scenario/` | an executor in a scripted world                                        |
| `conversations` | `src/talk/`     | stores, crypto, tools and a node, whose calls may be held or cancelled |

A few things are the corpus's and not the library's: the modules and the
integrity scheme rows name (`src/fixtures.rs`), a scenario's scripted world,
and the faults a conversation asks for.

A panic in the library fails the row it is in and no other: a row is answered
`{ "thrown": "a panic" }` and a conversation's call `refused` with code
`panic`, with the panic's message on stderr.

## The tests

From `rust/corbits-core`:

```sh
cargo test --workspace                        # the library, and the corpus
cargo test --workspace -- --include-ignored   # with bun: the TypeScript reference too
```

The ignored tests run `ts/check.ts`, where the reference must reach the same
states and refusals on every log, `ts/hub-interop.ts`, where the example worker
completes a run of the TypeScript hub, `ts/hub-documents.ts`, where another is
told of workflow documents while it works, `ts/documents.ts`, where the
TypeScript SDK must give random workflow documents the same hashes and
the runs of them the same decisions, and `ts/example-documents.ts`, where it
gives those of the examples the same hashes. They need bun and the
repository's installed packages.

`tests/workflows.rs` runs random workflows in random worlds, their functions
kept between decisions, forgotten now and then or run anew each time, and in
processes that die. `WANDER=5000` runs that many.

`CORBITS_CONFORMANCE` names another folder to read the corpus from.
`.cargo/config.toml` builds for the host, as the repository's own builds for
WebAssembly, so what is built is under `target/<host triple>/`.
