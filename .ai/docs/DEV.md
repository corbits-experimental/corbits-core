# Development

## Setup

Install [Bun](https://bun.sh) 1.4.4, then:

```sh
bun install
git config core.hooksPath .githooks
```

The hook runs `bun run check` before every commit.

## Scripts

| Script                                                   | What it does                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bun run check`                                          | Everything below but `schema`, `conformance`, `spec build`, `wasm` and `codegen:check`, in CI order.                                                                                                                                                                                                                                                                     |
| `bun run typecheck`                                      | `tsc -b` over the project references.                                                                                                                                                                                                                                                                                                                                    |
| `bun run lint`                                           | oxlint; warnings fail.                                                                                                                                                                                                                                                                                                                                                   |
| `bun run fmt:check`                                      | Prettier check (`bun run fmt` writes).                                                                                                                                                                                                                                                                                                                                   |
| `bun run boundaries`                                     | dependency-cruiser layering and public/private API rules.                                                                                                                                                                                                                                                                                                                |
| `bun run check-deps`                                     | Workspace dependencies, exports and tsconfig references per layer.                                                                                                                                                                                                                                                                                                       |
| `bun run spec check`                                     | The gate: every rule record against its checks, the lock and the generated pages. `--touched` reports only what the files changed since HEAD touch. A rule is a record in `packages/protocol/src/conformance/rules/<doc>/<area>.jsonl`; a citation goes stale when its rule's statement changes (`spec/lock.json`) and is re-confirmed with `bun run spec confirm <id>`. |
| `bun run test`                                           | All tests, including the ones that prove the boundary checks fail.                                                                                                                                                                                                                                                                                                       |
| `bun run loc`                                            | Production TypeScript lines per package, as a markdown table.                                                                                                                                                                                                                                                                                                            |
| `bun run schema`                                         | Regenerates `packages/protocol/schema/protocol.schema.json` and `EXPORTS.md`.                                                                                                                                                                                                                                                                                            |
| `bun run conformance`                                    | Regenerates the golden logs' states (`packages/protocol/src/conformance/states/`), the transitions' answers and `ports/operations.jsonl`.                                                                                                                                                                                                                                |
| `bun run spec build`                                     | Writes the generated pages under `.ai/docs/spec/` from the records (never edit them). To change a page, change a record, then `bun run spec build`.                                                                                                                                                                                                                      |
| `bun run spec <show\|for\|role\|ls\|grep\|rows\|impact>` | Looks rules up: `show <id>`, `for <path>` (the rules that bind a file), `role <role>`, `ls <prefix>`, `grep <words>`, `rows <id>` (the data rows citing it), `impact <id\|path>`. `rename <old> <new>` renames a rule and keeps its old id.                                                                                                                              |
| `bun run conformance:rows`                               | Runs the data rows (`packages/protocol/src/conformance/`, laid out by `manifest.json`, checked by `schemas/`) against the reference testees.                                                                                                                                                                                                                             |
| `bun run conformance:go`                                 | Runs the same rows with the Go runner in `conformance-go/`.                                                                                                                                                                                                                                                                                                              |
| `bun run conformance:spikes`                             | Builds Core in Rust and the Go and C++ spikes and runs the same rows on each (needs Go, cargo, CMake and Ninja). A row that fails, or is skipped without `spikes/unsupported.json` or the implementation's own naming its family, fails.                                                                                                                                 |
| `bun run wasm`                                           | Rebuilds every example's WebAssembly library from its Rust (Rust, below).                                                                                                                                                                                                                                                                                                |
| `bun run codegen:check`                                  | Checks the schema against two code generators (Code generation, below).                                                                                                                                                                                                                                                                                                  |

## Tests

`bun run test` runs everything, with 30 s for a test in every file. Plain
`bun test` gives that to the first file alone and Bun's 5 s to the rest: Bun
forgets what `scripts/test-setup.ts` sets once a file ends. One package's
tests: `bun test packages/adapters/log-store-sqlite` (any path prefix works),
or `bun test` inside the package's directory.

Two families skip unless asked for. The Postgres adapters (`log-store`,
`lease`, `inbox`, `blobs`) run when `PG_TEST_URL` is set, and without it each
skips with a message naming the variable; each creates and owns its own
tables:

```sh
docker run -d --name intx-pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
PG_TEST_URL=postgres://postgres:pw@127.0.0.1:5432/postgres bun test packages/adapters
```

`isolation-docker` runs when `DOCKER_TEST=1` and a Docker daemon answers.
The check that the committed WebAssembly libraries are what their Rust
sources build runs when `cargo` is on the path (Rust, below).

## Running the hub and a worker

From the repository root, in two shells. The hub picks one store family for
its log store, lease and inbox with `LOG_STORE`:

```sh
# an operator "op" and an executor "worker" that serves every director
export HUB_TOKENS='{"operator":[{"id":"op","token":"op"}],"executor":[{"id":"worker","token":"ex","serves":["*"]}]}'
# memory (default): gone when the hub stops
bun apps/hub/src/main.ts
# jsonl: one file per run, plus lease and inbox files, under DATA_DIR
LOG_STORE=jsonl DATA_DIR=/tmp/intx bun apps/hub/src/main.ts
# sqlite: one database file; its directory is created
LOG_STORE=sqlite SQLITE_PATH=/tmp/intx.db bun apps/hub/src/main.ts
# postgres: the container above
LOG_STORE=postgres DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
  bun apps/hub/src/main.ts
```

`WS_PORT=8081` serves the binding over WebSocket too, and a worker given
`HUB_URL=ws://localhost:8081` and `HUB_CODEC=cbor` reaches it there in
CBOR (`bun run spec ls wire.transport`); the operator API stays on `PORT`.

A token in `HUB_TOKENS` may be given as its digest instead, `"sha256":
"sha256-<hex>"` with the hex from `printf %s "$TOKEN" | shasum -a 256`
(`bun run spec show hub.auth.tokens.digest`).

Then a worker with scripted inference on a file of directors, as
[apps/worker](../../apps/worker/README.md) starts one.

A director that uses a module runs on a worker whose
`DIRECTORS` file also exports `adapters`, each module's adapter under the
module's name; the worker gives them to the executor beside the ports the
environment builds.

Start a run with `POST /runs` (`bun run spec grep 'POST /runs'`), or in code with
`connect({ hub, token })` of `@corbits-experimental/core-service`. For a
real model set `INFERENCE=anthropic` and `ANTHROPIC_API_KEY`;
`INFERENCE_MODEL` overrides the adapter's default model. Every variable
is in [apps/hub](../../apps/hub/README.md) and
[apps/worker](../../apps/worker/README.md).

## Examples

`examples/` is one package of single-file examples in numbered chapter
folders, each example numbered within its chapter
([examples](../../examples/README.md)). Run one with
`bun examples/01-agents/01-hello.ts`; `bun test tests/examples` runs them
all and checks each one's output against its `// expected` comments. An example
imports workspace packages by name and nothing else of `examples/` but its
own companion (`NN-chapter/NN-slug.<role>.ts`); `bun run boundaries` checks
both. A `NN-slug.steps.ts` is no companion but a program: the same
workflow as a `plan`, run and checked like any example.

## Demos

A demo under `demos/<name>/` is a workspace package of its own: a program
that shows Core in use across processes, run by hand
(`bun demos/companion/run.ts`) or played through headless
(`bun demos/companion/story.ts`). It imports workspace packages by name,
`tsc -b` checks it as it does `examples/`, and like the examples its
lines are counted in a table of their own, outside the production budget.

## Rust

The examples' functions in Rust (`bun run spec ls sdk.wasm`) are a cargo workspace at the root: `Cargo.toml`, with
`rust/corbits-fn`, the crate a function is written with, and one crate per
library under `examples/rust/<crate>`. Each built library is committed beside
its sources as `examples/rust/<crate>/<crate>.wasm`, so the examples run
without cargo. `rust-toolchain.toml` pins the compiler, since another
version makes other bytes, and `.cargo/config.toml` holds the flags of
function ABI 1. `scripts/wasm.ts` pins what else would vary, crate names and
local paths, so every machine makes the same bytes. After changing a crate run `bun run wasm`, which builds them
all into `target/wasm/` (ignored) and copies each library beside its sources; `bun
run wasm --check` builds and compares instead, and `bun test` runs that
check when `cargo` is installed. Rebuilt libraries
have new hashes and spend other fuel: both are pinned under
`packages/protocol/src/conformance`, by the `fixtures` of `wasm/fuel.jsonl` in
`manifest.json` and by that file's rows, which hold every example library to
the same answers metered as shipped. A new crate gets a row and a hash there.

### Core in Rust

`rust/corbits-core` is a workspace of its own, since it builds for the host:
`corbits-core`, the library that is published; `document/`, which reads stored
workflows, and `derive/`, its macros, both published under the same version and
before it, in that order; and `conformance/`, which is not published: the testee
that answers the shared rows, and the tests that read the corpus.
`bun run release:publish` publishes the npm packages alone. From that folder:

```sh
cargo test                                 # the library, and the corpus
cargo test -- --ignored                    # with bun: against the TypeScript reference and hub
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

Its examples are in chapters as the TypeScript ones are
([examples](../../rust/corbits-core/examples/README.md)): `cargo run --example
hello` runs one, and `cargo test --test examples` runs them all and checks each
one's output against its comments.

`bun run conformance:spikes rust` from the root runs every row it serves
([conformance/README.md](../../rust/corbits-core/conformance/README.md)). CI
runs these too; `bun run check` does not.

## Code generation

`bun run codegen:check` checks that the published JSON Schema is one code
generators can use (`bun run spec ls kind.schema`). `codegen/rust` generates the protocol's
types with typify in its build script; `codegen/go` with go-jsonschema,
which `go generate` runs as a tool its `go.mod` pins. The generated code is
ignored, not committed. It needs cargo and Go on the path, so `bun run
check` leaves it out; run it after changing a shape or the schema
generator. When a gap opens or closes it fails, naming the vectors, until
`codegen/allow-list.json` says so.

## RFC site

`rfc/` (`@intx/rfc`) is the Corbits Core RFC as a Fumadocs site on TanStack
Start. `bun run rfc:dev` serves it at <http://localhost:4321/docs>; `bun run
rfc:build` prerenders it into `rfc/dist/client`, which any static host
serves. Pages are MDX in `rfc/content/docs/`, ordered by each folder's
`meta.json`. The site has React and `.tsx`, so `check-deps` skips it and the
root `tsc -b` does not build it: `bun run --cwd rfc typecheck` checks it.
Prettier formats its MDX, so run `bun run fmt` after editing a page.

## Patched dependencies

`patches/@swc%2Fcore@1.16.22.patch` teaches swc's JavaScript `Visitor` the
`using` declaration, which dependency-cruiser walks with on TypeScript 7.0
(its own `tsc` parser needs TypeScript 7.1 or older than 7.0). Without it
`bun run boundaries` fails on every file with `await using`. The patch is pinned to
the exact `@swc/core` version in the catalog: bumping that entry drops the
patch and `boundaries` fails again, so re-create it with `bun patch` or drop
it once dependency-cruiser runs on this repository's TypeScript or
`@swc/core` ships the case itself.

## Adding a package

Which packages a new one may depend on is [AGENTS.md](AGENTS.md), Layering.

Create `packages/<name>` (or `packages/adapters/<name>`) with a
`package.json` whose only export is `".": "./src/index.ts"`, a
`tsconfig.json` extending `../../tsconfig.base.json` (one more `../` for an
adapter) that references `packages/protocol`, and `@corbits-experimental/core-protocol` under
`dependencies`. An adapter that uses the kit also lists `@corbits-experimental/core-adapter-kit`
there and references `packages/adapter-kit`; the tsconfig references must
match the workspace dependencies exactly. A package that may depend on more than
`@corbits-experimental/core-protocol`, as `sdk` and `service` do, also needs a case of its own in
`layerOf` (`scripts/check-deps.ts`) and in the rules of
`.dependency-cruiser.cjs`, with a negative case in `tests/boundaries`; until
then both checkers hold it to the protocol alone. An export beside `"."` is
listed in `SANCTIONED_EXPORTS`. Add the package to the root
`tsconfig.json` references, then run `bun install` and `bun run check`. A new
adapter follows the [adapter rules](spec/roles/adapter.md): its port's conformance suite,
`AsyncDisposable` if it owns resources, and the conformance rows it cites, with any failure code it adds.
