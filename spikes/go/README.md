# Go spike

Asks whether the protocol (0.44.0) can be implemented in another language
from the spec (`.ai/docs/GUIDE.md` and the pages under
`.ai/docs/spec/`) and its language-neutral fixtures, read in place:
`packages/protocol/schema/protocol.schema.json` and the files
`.ai/docs/spec/CONFORMANCE.md` lists under `packages/protocol/src/conformance/` (golden logs, the state
after each of their events, parse vectors, transition cases, the executor
scenarios, the name vectors and the endpoint verdicts). Standard library
only.

| package               | what                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `schema`              | the subset of JSON Schema the published schema uses, over RE2                            |
| `event`               | the envelope, one struct per core kind, closed parsing and writing                       |
| `name`                | names, patterns and access words: their refusals and matchers           |
| `state`               | the reducer and fold (`RunState`)                                                        |
| `transition`          | `validateTransition`, its rules a table of the transition rules' ids and codes                |
| `port`                | the ports' requests and answers, and the driven ops' shapes the executor reads           |
| `executor`            | director, commands and the executor, over port interfaces                                |
| `memstore`            | memory log store, lease and inbox                                                        |
| `httpport`            | the executor operations and `work.identity` and `work.claim` over HTTP; the endpoint rule |
| `weather`             | a hand-written director: a model call, a tool call, a reply                              |
| `internal/fixture`    | reads the conformance files in place                                                     |
| `internal/scenario`   | the executor scenarios' runner: scripted director, ports and lease, steps, matchers      |
| `internal/weatherrun` | the weather director end to end on the memory stores                                     |
| `cmd/*`               | `weatherlog` and `fold` write logs and states for the checks; `worker` claims from a hub |

## Build and test

```sh
cd spikes/go
gofmt -l . && go vet ./... && go test -race ./...
go run honnef.co/go/tools/cmd/staticcheck@latest ./...
go test -v ./internal/scenario   # one line per executor scenario
```

From the repository root, with Go on the `PATH`:

```sh
bun spikes/go/check/check-log.ts     # Go executor logs through TS parseEvent, validateTransition, runState
bun spikes/go/check/check-golden.ts  # Go and TS states equal after every event of every golden log
bun spikes/go/check/interop.ts       # Go worker against the TS hub over HTTP, crash and takeover included
```

## How far

The goldens parse and round-trip, fold to the state in `states/` after
every event and are legal event by event; every parse vector is accepted
or refused as its file says, and every transition row is answered as its
file says, the whole state or its code, and a refused one by its rule. A run's and a child's `pool` reach the
status and children views. Every vector of `names/valid.jsonl`,
`names/refused.jsonl` (by its reason), `names/words.jsonl` and
`names/matches.jsonl` holds, and
the published schema's `Name` agrees with the grammar on every name; every
one of the 78 verdicts of `transport/endpoints.jsonl` holds, by its
reason: `httpport.EndpointRefusal` is a grammar judged on the endpoint's
string, nothing normalised, so `127.1` and `LOCALHOST` are not endpoints.
The client refuses, before any request, an endpoint the rule refuses, and
a `ws` or `wss` one the rule admits, since it speaks HTTP only.

Every executor scenario in `conformance/scenarios/` passes, read at run
time and run in parallel under `testing/synctest`: its `Wait` is the
runner's rest, exactly (every goroutine blocked on another in the bubble),
and lease renewal runs on the bubble's clock. None is skipped. The executor serves
every driven port of PORT_OPS through one `Driven` interface over JSON,
keeps sealed envelopes out of the log, and fails an unresolved run when
`FailUnresolved` says so. Leases are integers; the executor appends its
events bare, and any append the store refuses loses the run. A driven port's `Call` makes the call and returns
an `Answer` to wait on, so the executor makes a batch's calls one after
another in its intents' log order and only waits for them on goroutines of
its own: the runner compares calls in the order they were made, with no
reordering. Every number in an event is read as the double nearest it and
written as `JSON.stringify` writes it. Modules, blobs, integrity and forks are not
implemented, and no scenario needs them: media and attachments parse as
their descriptors, and no blob operation is called.

Not implemented either: the node's side of the HTTP binding, so no door
(`hub/executor-access.jsonl` is not consumed), no `lease.holder`, no
sealing (a node's job) and no `/work/directors`; the client's `ca` and
`pin` (TLS is `net/http`'s, which a CA pool or a pinned key would be set
on through `httpport.Options.HTTP`); named children and access decisions,
which belong to the SDK and the node. It has no CBOR codec and no WebSocket
transport, so it speaks JSON over HTTP only. It
reads, folds and judges `values.erased` and a child's `input.childEnded`,
but has no erasure operation and pushes no child's end: a parent and its
children run only on a node that does.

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
