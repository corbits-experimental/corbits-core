# Go spike

Asks whether the protocol (0.48.0) can be implemented in another language
from the spec (`.ai/docs/GUIDE.md` and the pages under
`.ai/docs/spec/`) and its language-neutral fixtures, read in place:
`packages/protocol/schema/protocol.schema.json` and the files
`.ai/docs/spec/CONFORMANCE.md` lists under `packages/protocol/src/conformance/` (golden logs, the state
after each of their events, parse vectors, transition cases, the executor
scenarios, the name vectors and the endpoint verdicts). Standard library
only.

| package               | what                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `schema`              | the subset of JSON Schema the published schema uses, over RE2                             |
| `jsonv`, `codec`      | JSON values, canonical JSON, and the JSON and CBOR codecs                                 |
| `event`               | the envelope, one struct per core kind, closed parsing and writing                        |
| `name`                | names, patterns and access words: their refusals and matchers                             |
| `state`, `transition` | the reducer, its views and readers; `validateTransition`, a table of rules                |
| `module`, `held`      | modules a director carries and their folds; the values a state still holds                |
| `payload`, `blob`     | values spilled to blobs and put back, bytes listed and handed off, erasure                |
| `integrity`, `crypt`  | chained and signed logs; Ed25519, and X25519 sealing                                      |
| `port`                | the ports' interfaces, requests and answers                                               |
| `executor`            | director, commands, registry and the executor, over port interfaces                       |
| `node`                | the node: starts, forks, pushes, duties, settling, erasure and deletion                   |
| `memstore`            | memory log store, lease, inbox and blobs                                                  |
| `wire`, `door`        | operations, routes, frames and problems as values; who may call and append                |
| `httpport`            | the executor operations and `work.identity` and `work.claim` over HTTP; the endpoint rule |
| `weather`             | a hand-written director: a model call, a tool call, a reply                               |
| `internal/rows`       | answers the pure rows; `internal/talk` the conversations; `internal/scenario` scenarios   |
| `internal/*`          | the fixtures read in place, scripted ports, the weather director end to end               |
| `cmd/testee`          | the three as one testee, over stdin and stdout                                            |
| `cmd/*`               | `weatherlog` and `fold` write logs and states for the checks; `worker` claims from a hub  |

## Build and test

```sh
cd spikes/go
gofmt -l . && go vet ./... && go test -race ./...
go run honnef.co/go/tools/cmd/staticcheck@latest ./...
go test -v ./internal/scenario   # one line per executor scenario
```

From the repository root, with Go on the `PATH`:

```sh
bun run conformance:spikes go        # every shared row, conversation and executor scenario
bun spikes/go/check/check-log.ts     # Go executor logs through TS parseEvent, validateTransition, runState
bun spikes/go/check/check-golden.ts  # Go and TS states equal after every event of every golden log
bun spikes/go/check/interop.ts       # Go worker against the TS hub over HTTP, crash and takeover included
```

## How far

`bun run conformance:spikes go` asks this implementation every row of the
corpus, through the runner that judges the TypeScript reference. Every pure
row of the protocol, every conversation with the log store, lease, inbox,
blobs, crypto and node, and every executor scenario passes. What it does not
do is named in `../unsupported.json`: the SDK's directors, the WebAssembly
host, adapters of outside services, the hub and its client, and the
two-party example. A row outside that list that fails or is skipped fails
the check.

`httpport` speaks JSON over HTTP only: it refuses a `ws` or `wss` endpoint,
and TLS is `net/http`'s, which a CA pool or a pinned key would be set on
through `httpport.Options.HTTP`.

Choices of this implementation, which the spec leaves open:

- A scenario runs in a `testing/synctest` bubble, whose `Wait` is the
  runner's rest, exactly (every goroutine blocked on another in the bubble),
  and whose clock lease renewals run on. A bubble is only to be had inside a
  test, so `cmd/testee executor` makes its process one (`scenario.Serve`).
- A driven port's `Call` makes the call and returns an `Answer` to wait on,
  so the executor makes a batch's calls in its intents' log order and only
  waits for them on goroutines of its own.
- An op hands over bytes beside its JSON, each at a JSON Pointer into it.
- An input queued with data its kind does not take is pulled as an
  `event.Misfit`, so the executor can record it refused.
- Every number in an event is read as the double nearest it and written as
  `JSON.stringify` writes it.

The weather director runs to completion, and the TypeScript reference
accepts the logs it, its recovery and its cancel leave and folds the same
state after every event. A Go worker claims runs from a TypeScript hub it
reaches only over HTTP: it asks `work.identity` first and acts as the id
it answers, its credential's, and its claim names no executor and says the
format it writes; it refuses a plain-http hub that is not loopback unless
run with `-insecure`, and stops at an identity or a claim refused with a
4xx but 408 or 429. A second worker, on a credential of its own, takes over
a run after the first is killed mid-call, and the hub serves both runs as
completed. The check mints its tokens at run time and never prints them.
