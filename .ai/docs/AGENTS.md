# Working on Interchange

Read these rules first; before you change an area, run
`bun scripts/spec.ts for <path>` and `bun scripts/spec.ts show <id>` for the
rules that bind it, and read [GUIDE.md](GUIDE.md) for the concepts.
[DEV.md](DEV.md) covers setup and the scripts. `bun run check` must pass
before you say a change is done, and the
pre-commit hook runs it.

## Layering

- `packages/protocol` (`@corbits-experimental/core-protocol`) imports no workspace package.
- `packages/executor`, `packages/hub` and
  `packages/client` (`@corbits-experimental/core-client`, the hub's typed client) import
  `@corbits-experimental/core-protocol` and nothing else from the workspace.
- `packages/adapter-kit` (`@corbits-experimental/core-adapter-kit`) is shared, non-normative code
  for adapters and apps. It imports `@corbits-experimental/core-protocol` and nothing else.
- Every `packages/adapters/*` imports `@corbits-experimental/core-protocol` and
  `@corbits-experimental/core-adapter-kit` and nothing else from the workspace; never another
  adapter.
- `packages/sdk` (`@corbits-experimental/core`) is what an application imports. It has two
  halves. `src/internal/app` is the composition
  layer: it imports `@corbits-experimental/core-protocol`, `@corbits-experimental/core-executor`,
  `@corbits-experimental/core-adapter-kit` and adapters, and never the hub, its client or the
  service. Everything else under `src/internal` is the engine, which turns
  definitions into directors: it imports `@corbits-experimental/core-protocol` and itself, and
  nothing of the other half.
- The folders inside `packages/protocol` and `packages/sdk` are layers too, each
  importing only itself and those below it. `.dependency-layers.cjs` lists them
  and says what each is for. `lower.ts` and `durable.ts` are the engine's doors:
  `app/` imports no other file of it but `decision/parked.ts`.
- `packages/service` (`@corbits-experimental/core-service`) is a hub, a worker and a client for a
  program that runs in several processes. It stands over all the others and may
  import any of them. Of the packages, only this one imports
  `@corbits-experimental/core`, and none imports this one.
- `apps/*`, `examples/` and `tests/*` may import any workspace package. An
  app is a deployable process: it has a `src/main.ts`. An example is one
  file, `examples/NN-chapter/NN-slug.ts`, and may import nothing else of
  `examples/` but its own companion, `examples/NN-chapter/NN-slug.<role>.ts`. It may read a
  WebAssembly library built from its Rust under `examples/rust/` (DEV.md,
  Rust).

These rules hold for `devDependencies` too, and a layered package lists its
workspace dependencies under `dependencies`. A test that needs two layers (an
adapter against the hub, an example under the executor) lives in `tests/*`.

`bun run boundaries` (dependency-cruiser) checks imports and `bun run
check-deps` checks `package.json` and tsconfig references. There is no
override: a change that needs another workspace dependency changes the plan
first.

Within the Rust crate `corbits-core` a module imports from its own layer and
those below: text and bytes, events, state, ports and stores, the node, an
author's modules, tools, the director, workflows and documents, reports, the
executor, and what an application starts. `rust/corbits-core/tests/layers.rs`
places every module and lists the imports that do not yet hold to it; that
list only gets shorter.

## Public and private API

- A package's public API is exactly its `package.json` `exports` map, and that
  map has only `"."` pointing at `./src/index.ts`. Two packages have more:
  `@corbits-experimental/core-protocol` has `/conformance`, the runner-agnostic cases and golden
  logs, and `/conformance/bun`, their bun:test binders; `@corbits-experimental/core` has
  `/testing`, `/sqlite`, `/stored`, `/plan` (experimental), `/lint`, and
  `/node`, which is there for `@corbits-experimental/core-service` alone. No `main`,
  `module`, `types`, wildcards or `src/` subpaths.
- Import another package by its name, never by a path into it and never by a
  relative path that leaves your package.
- `src/internal/**` is private to its own package.

## Protocol is king

A port signature change is a `protocol` PR first and an adapter PR second,
never both in one PR.

## Code

- Named exports only; no default exports.
- Exported functions declare their parameter and return types.
- No React and no `.tsx`: nothing in this repository renders a UI, except
  the RFC site in `rfc/`, which `check-deps` leaves out of these rules.
- Comments explain why, not what the code already says.
- Every file is reachable from an entry point: a package's public entry,
  an app's `src/main.ts`, an example or its companion, a test, a script, or a
  file the code runs as its own process. `bun run boundaries` fails on dead
  code.

## Commits

Conventional Commits (`<type>(<scope>): <description>`), one package per PR.
No AI attribution lines (`Co-Authored-By` an AI, "Generated with ...") in
commits or PR descriptions.
