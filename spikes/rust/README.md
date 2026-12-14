# Interchange in Rust (spike)

The Interchange protocol, version 0.44.0, written in Rust from the spec (`.ai/docs/GUIDE.md` and the
pages under `.ai/docs/spec/`), to find out how far the spec
carries a third implementation. It reads the language-neutral fixtures in
`packages/protocol/src/conformance/` in place and uses the
TypeScript reference only as a black box, through the bun scripts in `ts/`.

What it covers:

1. Events: every event kind as a closed type, declared once per class in a
   table (`kernel_kinds!`, `driven_ops!`); every golden log parses and
   writes back unchanged, every vector of `parse/valid.jsonl` parses, and
   every vector of `parse/refused.jsonl` is refused for its reason
   (`tests/events.rs`).
2. The reducer: every golden log folds to the state `states/<log>.jsonl`
   records after each of its events (`tests/reducer.rs`).
3. `validate_transition`, its rules declared as §6's table (`rules!`): the
   golden logs are valid, each row of `transitions/refused.jsonl` is
   refused at its last event by its rule and code, and each row of
   `transitions/accepted.jsonl` is accepted into the whole state it answers
   (`tests/transitions.rs`).
4. The executor: every file of `conformance/scenarios/`, read at run time,
   runs on it with the scenario's director, driven ports and lease over the
   memory log store and inbox (`tests/scenarios.rs`, runner in
   `tests/support/scenario.rs`); none is skipped. A hand-written director
   (`src/demo.rs`: model call, tool call, reply) runs to completion
   (`tests/executor.rs`).
5. Names (`src/name.rs`): the name, pattern and access-word grammars,
   `matchName` and `matchWord`; every vector of `names/valid.jsonl` is
   taken, every one of `names/refused.jsonl` is refused for its reason,
   every word of `names/words.jsonl` read or refused as it says, and every
   one of `names/matches.jsonl` matches
   as it says (`tests/names.rs`). A `directorRef`, a pool and an executor
   id are names; a lease is an integer. `pool` on `run.started` and
   `child.spawned` folds into the status and children views, and the
   reference folds a log placed in pools the same way (`tests/reducer.rs`,
   `tests/typescript.rs`).
6. A worker (`src/bin/worker.rs`) that claims and runs a run from the
   TypeScript hub over HTTP (`ts/hub-interop.ts`). It asks
   `work.identity` before it claims and acts as the `executorId` it
   answers, the id of the credential its token is, and the interop test
   checks every event after `run.started` names it. Its claim names no
   executor and says the format it writes. The hub URL is its argument and
   the token `HUB_TOKEN`; the interop test makes both tokens at run time.
   Any 4xx to either call but 408 and 429 stops it; anything else is tried
   again.
7. Transport security: the HTTP client refuses, when it is made and
   before any request, an endpoint its token may not travel to, as
   `endpointRefusal` does (`src/transport.rs`: a grammar judged on the
   string, nothing normalised), unless given `insecure` (`--insecure` on
   the worker); every one of the 78 vectors of
   `transport/endpoints.jsonl` is accepted or refused for its reason
   (`tests/transport.rs`). The rule admits `ws` and `wss`; the client
   refuses them with its own error, since it speaks HTTP only.

It has no CBOR codec and no WebSocket transport,
so it speaks JSON over HTTP only.

Out of scope: the SDK, modules beyond their event grammar, WASM, integrity
and signing (the node seals, and an executor sends events bare, so the
executor needs none), blobs and spilling (media and attachments parse as
their descriptors, and no blob operation is called), erasure (`values.erased`
parses, folds and is judged, but nothing erases), pushing a child's end
(`input.childEnded` parses, folds and is judged, and only a node pushes
one), the HTTP server side, real model
providers, and the lease port's `abandoned` and `holder`, which only a node
asks. There is no door, so `hub/executor-access.jsonl` is not read. TLS:
reqwest is built without a TLS feature, so the worker reaches `http:` only;
turning on its `rustls-tls` feature is where `https:`, and `ca` and `pin`
(a custom root and a certificate verifier over the server's
SubjectPublicKeyInfo), would plug in, in `HttpPorts::new`.

## Build and test

```sh
cargo test                            # levels 1 to 5 and 7
cargo test -- --ignored               # with bun: the TypeScript reference agrees
                                      # on every log, state and refusal, folds every
                                      # log the scenarios leave, and level 6
cargo clippy --all-targets -- -D warnings   # clippy::pedantic, see Cargo.toml
cargo fmt --check
```

`.cargo/config.toml` builds for the host, since the repository's own builds
for WebAssembly.
