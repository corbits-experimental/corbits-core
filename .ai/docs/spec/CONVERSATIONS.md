# Conversations

Written by scripts/spec-conversations.ts. Do not edit. Protocol 0.49.1.

A row of a `stepped` file in `packages/protocol/src/conformance` is a conversation: `steps`, each a call and what it answers, with one target (`port`). Its runner binds names, matches answers, pages and races; a testee only makes the calls it is sent. `schemas/stepped-row.schema.json` gives a row's shape. The reference's testee is `bun tests/e2e/src/conversation-testee.ts`.

## Contents

- [Over stdio](#over-stdio)
- [What a testee offers](#what-a-testee-offers)
- [A port](#a-port)
- [A node](#a-node)
- [The other targets](#the-other-targets)

## Over stdio

One JSON request a line on the testee's stdin, one reply a line on its stdout, each reply carrying its request's `id`. Replies to calls may come in any order; every other request is answered before the next is sent.

| request                                                                   | reply                                                                                                                                                                                  |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"op":"hello"}`                                                          | `ok: { format, implementation, ports, offers }`: the targets it answers for, and the optional parts it built                                                                           |
| `{"op":"open","port","clock"?}`                                           | `ok: { fixture? }`: a fresh target under the handle `main`, on an injected clock starting at `clock` when given (sent only when `clock` is offered). A driven port answers its fixture |
| `{"op":"another","handle"}`                                               | `ok: {}`: a second handle on the same backing                                                                                                                                          |
| `{"op":"call","handle","operation","request","bytes"?,"aborted"?,"fed"?}` | an outcome (below). `bytes` is `{"base64"}`, or `{"chunks":[...],"end":"close"\\                                                                                                       | "error"}`. `aborted`: the call's signal has fired before it is made. `fed`: the bytes come by later `feed`s, and the testee first sends `{"id","reading":true}` once the port has asked for bytes |
| `{"op":"feed","call","bytes","end"?}`                                     | `ok: {}`: more bytes for the call with that id                                                                                                                                         |
| `{"op":"cancel","call"}`                                                  | `ok: {}`: that call's signal fires                                                                                                                                                     |
| `{"op":"advance","ms"}`                                                   | `ok: {}`: the injected clock moves on; what falls due by then has fallen due before the answer                                                                                         |
| `{"op":"close"}`                                                          | `ok: {}`: the target and its handles are dropped                                                                                                                                       |

A call's outcome is one of:

- `{ "id", "answer" }`: what it answered, as canonical JSON: an absent value null, bytes `{ "base64" }`.
- `{ "id", "refused": { "code", "or"? } }`: the code it was refused with, and in `or` others it may stand for where a binding cannot tell them apart.
- `{ "id", "unsupported": "why" }`: the row is skipped, never passed.

Any request the testee itself cannot carry out is answered `{ "id", "error": "why" }`.

## What a testee offers

A row lists in `requires` what it needs beyond the target itself, and is skipped where `hello` does not offer it.

| name           | target    | what it means                                                                                            |
| -------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| `clock`        | any       | `open` takes `clock`, and `advance` moves it                                                             |
| `held`         | any       | a call may be left unanswered while others are made                                                      |
| `another`      | a store   | `another` gives a second handle on the same backing                                                      |
| `race`         | a store   | calls sent together are served together                                                                  |
| `cancel`       | a store   | a call's signal may fire while it runs                                                                   |
| `fed-bytes`    | blobs     | a put takes its bytes as they are fed                                                                    |
| `faults`       | node      | the `faults.*` calls                                                                                     |
| `socket`       | hub       | it answers behind a real socket                                                                          |
| `reader`       | isolation | `fixture.reader`: a tool the sidecar runs that answers `{ name }` with the text delivered under `name`   |
| `dying`        | isolation | `fixture.dying`: a spec whose sidecar says hello and dies as the first message reaches it                |
| `failing`      | tools     | `fixture.failing`: a call whose tool fails on its own                                                    |
| `pending`      | tools     | `fixture.pending` `{ input, pending }`: a call answered pending, and that `pending`                      |
| `bad-argument` | tools     | `fixture.badArgument` `{ input, content }`: a call whose arguments do not fit, and the `isError` content |
| `hanging`      | tools     | `fixture.hanging`: a call whose tool runs until it is cancelled                                          |
| `timing`       | any       | the row runs on real time and never gates a commit; every other row is fixed by the injected clock       |

## A port

The calls are the port's operations as `packages/protocol/schema/ports/<port>.port.json` describes them.

A driven port's harness is the testee's to build, so that every answer is fixed in advance, and `open` answers its fixture: the values rows name as `fixture/...`. Rules [port.suites.driven.*](reference/protocol.md#port.suites.driven) say what each holds. An inference fixture has `reply` `{ input, text }` and `toolCall` `{ input, name, arguments }`, answered as a scripted provider would.

## A node

A node wired to four stores, the executor id of its leases being `node`. Every handle is the one world. A call `<port>.<operation>` (`log-store.append`, `blobs.stat`) is made on the same stores by the row itself, as another party.

| call                                                      | given                                                                                                                                                                                                                                                        | answers                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `node.configure`                                          | `spill: { over }` the size above which values leave the log; `leaseTtlMs`; `ids`, the event ids to mint, in order (random once they run out); `now`, where the node's own clock stands when it is not the stores'; `blobs: false`, a node with no blob store | nothing                                                                                                       |
| `node.start`                                              | a start: `runId`, `directorRef`, `trigger`, `scheduleToStartMs`, ...                                                                                                                                                                                         | `started`, `exists`, `deleted`, `busy`, `too-large` or `blob-not-held`                                        |
| `node.fork`                                               | `from`, `through`, `runId`                                                                                                                                                                                                                                   | `{ ok: true }` or `{ ok: false, error }`                                                                      |
| `node.push-input`                                         | `runId`, `input`, `principal`?                                                                                                                                                                                                                               | what the push answers                                                                                         |
| `node.serve-duties`                                       | `runId`, `now`?                                                                                                                                                                                                                                              | what is still to come (`nextAt`), when anything is                                                            |
| `node.settle`                                             | `runId`                                                                                                                                                                                                                                                      | `{ ended, dueInMs? }`                                                                                         |
| `node.erase-run`, `node.erase-unnamed`, `node.delete-run` | `runId`, `principal`?                                                                                                                                                                                                                                        | `{ ok: true }` or `{ ok: false, error }`                                                                      |
| `node.erase-values`                                       | `runId`, `values`, `principal`?                                                                                                                                                                                                                              | `{ ok: true }` or `{ ok: false, error }`                                                                      |
| `faults.fail`                                             | `call`, `nth` (default 1)                                                                                                                                                                                                                                    | nothing; that call the node makes is refused with the code `fault`, and so is the node operation that made it |
| `faults.hold`                                             | `call`, `nth` (default 1)                                                                                                                                                                                                                                    | nothing; that call the node makes waits until `faults.go`                                                     |
| `faults.reached`                                          | `call`                                                                                                                                                                                                                                                       | nothing, once the held call has been made                                                                     |
| `faults.go`                                               | `call`                                                                                                                                                                                                                                                       | nothing; the held call goes on to the store                                                                   |
| `faults.calls`                                            |                                                                                                                                                                                                                                                              | the calls the node made since this was last asked, in order                                                   |

`faults.*` name the node's calls as `<port>.<operation>` and count them by that name from when the world was opened; the row's own calls are never counted. So a row that gives `nth` or asks `faults.calls` fixes which calls a node makes and in what order, as the rules it cites do.

## The other targets

Each is a program of its own; a testee offers those its implementation has.

### `hub`

A hub at a base URL, asked over HTTP and driven past it by its control channel. `advance` moves its clock and its stores'. Its credentials are `operator` (may erase), `alice` (may not) and `exec` (an executor serving every director), each with the token `<name>-token-0123456789abcdef`.

- `configure` `{ credentials?, spill?, maxBlobBytes?, faults?, processes?, integrity?, maxUnreadBytes? }`: the hub opened again so configured. `processes` is how many hubs share its stores, and `integrity` whether it `links` or `signs` its logs. `faults` says by store operation how a store misbehaves: `ignored`, `fails-once`, `fails-twice`, `hangs`, `{ once, after? }` or `{ every }`, the last two an answer given in the store's place.
- `request` `{ as? \| token?, method, path, headers?, body?, raw?, chunked?, via? }`: an HTTP request, `as` a credential's name, `path` a string or its parts (text and values by turns, each value encoded as one segment), `via` which process answers. A success answers `{ status, body }` and a problem is a refusal by its code; `raw` answers every status as `{ status, headers, body, text, code? }`.
- `store-calls`: what the hub asked of its stores since this was last read, `[{ call, with }]`.
- `revoke` `{ name }`: the application stops answering for that credential.
- `<store>-<operation>` (`inbox-pull`, `log-store-append`): that operation of the hub's own stores, past its door.
- `stream-open`, `stream-read` `{ stream, count }`, `stream-close`: an event stream held open. `connect`, `send`, `answer`, `hang-up`: a TCP connection written by hand. `socket-open`, `socket-send` `{ socket, frames }`, `socket-receive` `{ socket, count }`, `socket-close`: a WebSocket.

### `client`

An executor's remote ports and its worker, against a hub the row plays.

- `serve` `{ protocol?: "http" \| "ws", replies }`: the hub, per operation its replies in order, `{ status?, body?, closes? }`; a call past the last is held open.
- `connect` `{ token, proxy? }`: the client of that hub, with `proxy` in an environment that names a proxy. `call` `{ operation, with }`: one call it makes. `work` `{ directors }`: a worker holding a director by each ref.
- `heard` `{ count }`: every call the hub had, once it had that many, `[{ operation, connection, token, body }]`. `hung-up`: once a connection the hub closed is closed at both ends. `told` `{ count }`: what the worker told its operator of runs it could not run. `proxied`: how many connections the proxy had.

### `sidecar`

A sidecar program holding the tools `read`, `context` and `environment`, the row playing the adapter that launched it.

- `send` `{ message }` one JSON line, or `{ text }` a line as it is, on its stdin. `receive` `{ count? }`: the next messages of its stdout. `close-input`: its stdin closes. `exit`: the code it exits with.

### `sidecar-adapter`

An isolation adapter over a launcher, the row playing the process it launches. A start waits 500 ms for its hello and a stop 200 ms for an exit.

- `start`, `deliver`, `call`, `stop`: the port's operations.
- `launched`: the spec a process was launched for. `heard`: the next message the process read. `say` `{ message }` or `{ text }`: a line on its stdout. `exit`: the process exits. `terminated`: whether the adapter ended it, waiting for that when `wait` is given.

### `module`

The adapter of an application's module with one idempotent op.

- `call` `{ key }`: that op, on an input it answers without error, for an intent of its own each time; the answer is its `PortResult`.

### `runtime`

A node of one process that runs every run itself, on a clock where a wait passes at once.

- `open` `{ directors?, previous? }`: a runtime on the row's stores, the one before it closed. Each director is `{ ref, hash, does }`, `does` being `ends` (completes at once), `waits` (sets a timer five seconds out and completes on it) or `listens` (completes on an input).
- `run` `{ ref?, runId?, pool? }`: starts a run or goes on with one, until it settles, `{ runId, status }`. `send` `{ runId, input }`: a message for a run. `events` `{ runId }`: its log.
