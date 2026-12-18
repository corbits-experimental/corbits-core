# Role: node

Generated from the rule records. Do not edit. Protocol 0.47.1.

A node supplies the ports, holds the stores and leases, starts runs, carries out the duties the log asks of the world outside a run, and authenticates its callers.

## Contents

- [adapter](#adapter)
- [op](#op)
- [port](#port)
- [wire](#wire)
- [blob](#blob)
- [child](#child)
- [decision](#decision)
- [director-version](#director-version)
- [director](#director)
- [erase](#erase)
- [event](#event)
- [exec](#exec)
- [fork](#fork)
- [format](#format)
- [gate](#gate)
- [id](#id)
- [input](#input)
- [integrity](#integrity)
- [log](#log)
- [module](#module)
- [party](#party)
- [readers](#readers)
- [reading](#reading)
- [run](#run)
- [timer](#timer)
- [value](#value)
- [view](#view)

## adapter

<a id="adapter.access.allow-all.replaced"></a>
**adapter.access.allow-all.replaced** · MUST · unchecked — A policy passed in replaces the default `allowAll`, so a list meant to keep allowing the rest ends with `allowAll`.

## op

<a id="op.binding.executor-only"></a>
**op.binding.executor-only** · MUST · rows — The binding carries the executor's operations, and only them:

```
log-store.append   AppendRequest    → AppendResult
log-store.read     ReadRequest      → Event[]
log-store.head     HeadRequest      → number
lease.acquire      AcquireRequest   → AcquireResult
lease.renew        RenewRequest     → RenewResult
lease.release      ReleaseRequest   → ReleaseResult
inbox.pull         PullRequest      → NewInput[]
inbox.ack          AckRequest       → no value
blobs.put          PutBlobHead + bytes → PutBlobResult { blob, size }
blobs.get          GetBlobRequest   → BlobHead { size } + bytes
blobs.stat         StatBlobsRequest → (number | null)[]
work.identity      {} or nothing    → ExecutorIdentity { executorId, serves, spawns?, pools?, scope? }
work.claim         ClaimRequest     → Claimed { runIds }
```

<a id="op.binding.node-own"></a>
**op.binding.node-own** · MUST · rows — A node's own operation (`lease.holder`, `lease.abandoned`, `lease.listen`, `lease.retire`, `inbox.push`, `inbox.waiting`, `inbox.listen`, `inbox.delete`, `log-store.list-runs`, `log-store.delete`, `blobs.delete`) is no operation of the binding, and a node answers it, as any name it does not serve, 404 `{ error: "unknown operation" }`, whoever calls.

<a id="op.request.port"></a>
**op.request.port** · MUST · rows — A request is the port's request.

<a id="op.request.parsed"></a>
**op.request.parsed** · MUST · rows — The node checks a request with `parse` against the request's schema, an append with `parseAppendRequest`, answering 400 with the port not called when it fails.

Why: a batch the store would reject as malformed writes nothing.

<a id="op.request.pinned"></a>
**op.request.pinned** · MUST · rows — `conformance/wire/bodies.jsonl` pins every field of every executor operation's request, read or refused.

<a id="op.request.fencing-append"></a>
**op.request.fencing-append** · MUST · rows — An append with no events is the fencing append and passes through like any other.

Example `hub/executor-access.jsonl#an-append-with-no-events-the-fencing-append-passes-through`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": {
      "operation": "log-store.append",
      "body": { "runId": "victim", "lease": 2, "events": [] }
    },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": "accepted"
}
```

<a id="op.request.expected-seq-omitted"></a>
**op.request.expected-seq-omitted** · MUST · ts — An `expectedSeq` an append with no events omits stays omitted.

<a id="op.answer.port-result"></a>
**op.answer.port-result** · MUST · ts — An answer is the port's result.

<a id="op.answer.no-value"></a>
**op.answer.no-value** · MUST · rows — An operation that returns nothing answers 204.

<a id="op.answer.caller-gone"></a>
**op.answer.caller-gone** · MUST · ts — A port call that rejected because the caller went away answers 499.

<a id="op.pull.wait-cap"></a>
**op.pull.wait-cap** · MAY · unchecked — A node may cap a pull's `waitMs` (the hub caps it at 30 s).

<a id="op.pull.aborts"></a>
**op.pull.aborts** · MUST · ts — A node aborts the port call when the call goes away.

<a id="op.token.unknown"></a>
**op.token.unknown** · MUST · rows — A missing or unknown token answers 401.

<a id="op.token.not-allowed"></a>
**op.token.not-allowed** · MUST · rows — A token not allowed the operation answers 403.

<a id="op.append.answer"></a>
**op.append.answer** · MUST · ts — An append's answer is the port's result and never carries the events as stored.

<a id="op.request.over-limit"></a>
**op.request.over-limit** · MAY · unchecked — A node may answer 413 to any other request over its limit (the hub's is 64 MiB).

<a id="op.bytes.no-codec"></a>
**op.bytes.no-codec** · MUST · unchecked — A blob's bytes never pass through a codec.

<a id="op.bytes.in"></a>
**op.bytes.in** · MUST · types — A `bytes-in` call carries a blob's bytes: it is its head, encoded, then the raw bytes, framed as each transport frames them.

Type: [`PutBlobHead`](../../EXPORTS.md)

<a id="op.bytes.out"></a>
**op.bytes.out** · MUST · types — A `bytes-out` answer carries a blob's bytes: it is its head, then the raw bytes, framed as each transport frames them.

Type: [`BlobHead`](../../EXPORTS.md)

Why: a reader takes the size before the first byte.

<a id="op.bytes.refused"></a>
**op.bytes.refused** · MUST · ts

| key             | when                                                          | answer                       | message        |
| --------------- | ------------------------------------------------------------- | ---------------------------- | -------------- |
| `stated-over`   | a put whose head states more than the node's `maxBlobBytes`   | 413, before any byte is read |                |
| `counted-over`  | a put that states no size, once its bytes pass `maxBlobBytes` | 413                          |                |
| `size-mismatch` | a put whose bytes are not the size it states                  | 400                          |                |
| `no-such-blob`  | a get of a blob the run does not hold                         | 404                          | `no such blob` |

<a id="op.door"></a>
**op.door** · MAY · unchecked — A node may hold an executor's calls to its credential (the hub does).

<a id="op.door.answers"></a>
**op.door.answers** · MUST · rows

| key                  | when                                                                        | answer                                                                                     | message              | example                                                                                  |
| -------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------- |
| `unreached`          | a run the credential does not reach, on every operation that names a run    | 404                                                                                        | `no such run`        | `hub/executor-access.jsonl#a-run-outside-a-credential-s-serves-is-no-such-run-to-log`    |
| `acquire-as-another` | an acquire as another id                                                    | 403                                                                                        | `not-this-executor`  | `hub/executor-access.jsonl#a-credential-may-not-acquire-as-another-executor`             |
| `actor-another`      | an event whose actor names another executor                                 | 403                                                                                        | `not-this-executor`  | `hub/executor-access.jsonl#an-event-may-not-name-another-executor`                       |
| `append-lease-lost`  | an append by one that does not hold the run's live lease                    | `{ ok: false, error: "LeaseLost" }`, as the port answers a lost lease                      |                      | `hub/executor-access.jsonl#an-executor-that-does-not-hold-the-lease-may-not-append`      |
| `renew-lease-lost`   | a renew by one that does not hold the run's live lease                      | as the port answers a lost lease                                                           |                      | `hub/executor-access.jsonl#an-executor-that-does-not-hold-the-lease-may-not-renew-it`    |
| `release-lease-lost` | a release by one that does not hold the run's live lease                    | `{ ok: false, error: "LeaseLost" }`, changing nothing, as the port answers a stale release |                      | `hub/executor-access.jsonl#an-executor-that-does-not-hold-the-lease-may-not-release-it`  |
| `lease-lost`         | a pull, an ack or a blob put by one that does not hold the run's live lease | 409                                                                                        | `lease lost`         | `hub/executor-access.jsonl#an-executor-that-does-not-hold-the-lease-may-not-call-inbox`  |
| `past-head`          | an append past the head                                                     | the port's `SequenceConflict`                                                              |                      | `hub/executor-access.jsonl#an-append-past-the-run-s-head-is-refused-before-it-is-judged` |
| `other-lease`        | an event naming another lease                                               | 403                                                                                        |                      | `hub/executor-access.jsonl#an-event-names-the-lease-it-is-appended-under`                |
| `input-not-held`     | an input the inbox does not hold                                            | 403                                                                                        |                      | `hub/executor-access.jsonl#an-input-the-inbox-does-not-hold-may-not-be-appended`         |
| `spawn`              | a child its credential may not spawn                                        | 403                                                                                        |                      | `hub/executor-access.jsonl#a-credential-that-lists-spawns-spawns-only-those-refs`        |
| `first-events`       | appending a run's first events                                              | 403                                                                                        |                      | `hub/executor-access.jsonl#an-executor-may-not-append-a-run-s-first-events`              |
| `invalid-transition` | an event that breaks its run's transition rules                             | 409                                                                                        | `invalid transition` |                                                                                          |

Example `hub/executor-access.jsonl#a-run-outside-a-credential-s-serves-is-no-such-run-to-log`:

```json
{
  "given": {
    "credential": { "id": "esp-bench", "serves": ["device/relay/*"] },
    "call": { "operation": "log-store.read", "body": { "runId": "victim" } },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="op.door.operator-append"></a>
**op.door.operator-append** · MUST · ts — A node that signs answers an operator's append of events 403 `forbidden`.

Why: its door would prove them as the node's word.

<a id="op.held.judged-again"></a>
**op.held.judged-again** · MUST · rows — A node judges a held call's caller again before it answers, as it judged it when asked.

Example `hub/executor-access.jsonl#a-held-claim-is-judged-again-before-it-answers-on-the`:

```json
{
  "given": {
    "credential": {
      "id": "lab/bench-1",
      "serves": ["report"],
      "pools": ["lab"]
    },
    "call": {
      "operation": "work.claim",
      "body": { "format": 1, "max": 4, "waitMs": 20000 }
    },
    "facts": {},
    "during": { "credential": { "id": "lab/bench-1", "serves": ["other"] } }
  },
  "answer": "accepted"
}
```

<a id="op.identity"></a>
**op.identity** · MUST · rows — `work.identity` answers the caller's executor credential as the node holds it, `ExecutorIdentity`: its `executorId`, which the executor acquires and appends as, and what it serves, spawns, the pools it lists and its scope.

Example `hub/executor-access.jsonl#work-identity-answers-any-executor-s-credential`:

```json
{
  "given": {
    "credential": {
      "id": "lab/bench-1",
      "serves": ["report"],
      "pools": ["lab"]
    },
    "call": { "operation": "work.identity", "body": {} },
    "facts": {}
  },
  "answer": "accepted"
}
```

<a id="op.identity.refused"></a>
**op.identity.refused** · MUST · rows — An operator's token answers `work.identity` 403, none 401.

<a id="op.claim.no-executor"></a>
**op.claim.no-executor** · MUST · rows — `work.claim` is how an executor asks a node for work, and its request names no executor: the caller's credential does.

<a id="op.claim.fields"></a>
**op.claim.fields** · MUST · rows — `format`, the format the executor writes, is required, and `max` is at least 0, `directors` and `previous`, when given, the `{ ref, hash }` of the directors the executor holds, current and kept.

<a id="op.claim.closed"></a>
**op.claim.closed** · MUST · rows — A claim's request is checked with `parse` against `ClaimRequest`, which is closed: a key the node does not know answers 400 naming it.

<a id="op.claim.answer"></a>
**op.claim.answer** · MUST · rows — A claim's answer is at most `max` run ids, of runs `pickDirector` over its `directors` and `previous` resolves, that have something for an executor to do.

<a id="op.claim.work"></a>
**op.claim.work** · MUST · rows — A run has something for an executor to do with an input deliverable now (`inbox.waiting`, a timer's firing included) or a lease left for the next holder (`lease.abandoned`).

<a id="op.claim.advice"></a>
**op.claim.advice** · MUST · rows — A claim's answer is advice: the executor acquires each run's lease itself, and a run another executor holds comes back `busy`.

<a id="op.claim.hold"></a>
**op.claim.hold** · MAY · unchecked — A node may hold a run it offered back from the next claims for a moment.

Why: executors asking at once do not all take the same runs.

<a id="op.claim.max-zero"></a>
**op.claim.max-zero** · MUST · rows — `max: 0` asks for none and says the executor still serves its `directors`.

<a id="op.claim.wait"></a>
**op.claim.wait** · MUST · rows — With `waitMs`, a claim with nothing to offer waits up to that long (the hub caps it at 30 s) and answers once a run it may offer this claimant has work, or empty at the deadline.

<a id="op.claim.wait.reach"></a>
**op.claim.wait.reach** · MUST · ts — A claim that waits never answers early for a run the claimant cannot reach.

<a id="op.claim.max-zero-no-wait"></a>
**op.claim.max-zero-no-wait** · MUST · rows — `max: 0` never waits.

<a id="op.claim.unfit"></a>
**op.claim.unfit** · MUST · rows — A node answers 409 `{ error: "unfit", detail }` only to a claim whose format it does not read, its `detail` saying what to change (the hub does).

<a id="op.operator"></a>
**op.operator** · MAY · unchecked — A node of this binding may also serve an operator (the hub does).

<a id="op.operator.api"></a>
**op.operator.api** · MUST · unchecked — The operator API is JSON over HTTP, and its bodies are protocol shapes, so a node and a client read the same ones:

```
POST /work/directors                 {} or no body         → ServedDirectors
POST /runs                           StartRequest          → 201 Started
POST /runs/:id/inputs                NewInput              → 202
POST /runs/:id/cancel                CancelRequest         → 202
POST /runs/:id/gates/:gateId/answer  GateAnswer            → 202
POST /runs/:id/erase                 EraseRequest?         → 204
DELETE /runs/:id                                           → 204
GET  /runs                           ?cursor&limit&order&live&label.<name>  → RunsPage
GET  /feed                           ?after&label.<name>   → SSE, one `runs` per RunsPage
GET  /gates                          ?runId&label.<name>   → OpenGate[]
GET  /runs/:id                                             → RunReport<ServedState>
GET  /runs/:id/events                ?from&limit&stored    → Event[]
GET  /runs/:id/stream                ?from, Last-Event-ID  → SSE, `event` per entry, `head` per batch
GET  /runs/:id/:view                 a name in VIEW_NAMES  → that view of ServedState
```

<a id="op.operator.directors"></a>
**op.operator.directors** · MUST · rows — `/work/directors` answers what the node heard from the executors that claim on it, `ServedDirectors`, to an operator or an executor whose credential reaches every run, and 403 to any other.

<a id="op.request-schemas"></a>
**op.request-schemas** · MUST · rows — `StartRequest`, `CancelRequest`, `ClaimRequest` and `EraseRequest` are each a schema checked with `parse`.

<a id="op.operator.input-id"></a>
**op.operator.input-id** · MUST · rows — `POST /runs/:id/inputs` takes a `NewInput` with its `inputId`, and a server refuses one without it (`invalid-request`, naming `data.inputId`) rather than mint one ([input.id.from-source](#input.id.from-source)).

Why: a retried post is appended once.

<a id="op.runs-page.query"></a>
**op.runs-page.query** · MUST · rows — `GET /runs` answers the rows in the order `listRuns` gives, `order=newest` its `newest`, `live=true` its `live`, and each `label.<name>=<value>` one of its `labels`.

<a id="op.operator.report"></a>
**op.operator.report** · MUST · ts — `GET /runs/:id` answers `runReport` of the run and its tree with the state as `ServedState`.

<a id="op.operator.gates-label"></a>
**op.operator.gates-label** · MUST · rows — `GET /gates` keeps the runs that carry the `label.<name>` given.

<a id="op.operator.stored"></a>
**op.operator.stored** · MUST · ts — `?stored` answers the events as the log holds them, which is what a chain covers.

Why: the events as stored are what a chain covers.

<a id="op.operator.stream"></a>
**op.operator.stream** · MUST · ts — The stream sends `id: <seq>`, `event: event`, `data: <Event>` per entry and, each time it has sent every event appended so far, `id: <seq>`, `event: head`, `data: <seq>`.

<a id="op.operator.stream.resume"></a>
**op.operator.stream.resume** · MUST · ts — With `Last-Event-ID` and no `from` the stream starts after that seq.

<a id="op.operator.feed"></a>
**op.operator.feed** · MUST · ts — The feed sends `id: <cursor>`, `event: runs`, `data: <RunsPage>` per page of runs that changed, from `after` or `Last-Event-ID`.

<a id="op.problem-of"></a>
**op.problem-of** · MUST · ts — `problemOf(failure): { status; body: Problem }` answers a node procedure's Failure with its message as `detail`:

| code                 | status | `error`            |
| -------------------- | ------ | ------------------ |
| `invalid-request`    | 400    | bad request        |
| `no-such-run`        | 404    | no such run        |
| `not-found`          | 404    | not found          |
| `denied`             | 403    | denied             |
| `run-ended`          | 409    | run ended          |
| `run-exists`         | 409    | run exists         |
| `run-deleted`        | 410    | run deleted        |
| `run-busy`           | 409    | run busy           |
| `unknown-module`     | 409    | unknown module     |
| `unsupported-format` | 409    | unsupported format |
| `run-live`           | 409    | run live           |
| `value-in-use`       | 409    | value in use       |
| `blob-not-held`      | 409    | blob not held      |
| `run-closed`         | 409    | run closed         |
| `too-large`          | 413    | too large          |
| any other            | 500    | internal error     |

<a id="op.problem-of.internal"></a>
**op.problem-of.internal** · MUST · ts — The last row of the table of `problemOf`, any other code, carries no `detail`.

Why: a cause that may describe the deployment is not sent.

<a id="op.problem.bad-body"></a>
**op.problem.bad-body** · MUST · rows — A body that fails its schema is 400 "bad request" with the parser's message as `detail`.

<a id="op.failure-of"></a>
**op.failure-of** · MUST · ts — `failureOf(status, problem): Failure` reads a refusal back through the table: the code of the row whose status and `error` it is, none for a pair no row names (a 401, a 500), and `detail` as the message, or `<error> (<status>)` without one.

## port

<a id="port.log.owed.node"></a>
**port.log.owed.node** · MUST · ts — A node that stores the events and then fails a duty they create answers `owed: true`, the events standing.

<a id="port.lease.listen.node-only"></a>
**port.lease.listen.node-only** · MUST · rows — `listen` is a node's, which runs one listen loop over its lease and inbox: never served over HTTP.

Why: a node runs one listen loop over its lease and inbox.

<a id="port.inbox.listen.node-only"></a>
**port.inbox.listen.node-only** · MUST · rows — The inbox's `listen` is a node's alone and is never served over HTTP.

<a id="port.access.default"></a>
**port.access.default** · MUST · rows — A node given no access port decides with access-static's `allowAll`, one rule allowing everything under the id `allow-all`.

Why: a decision's `matched` shows the default allowed it.

<a id="port.integrity.unless-given"></a>
**port.integrity.unless-given** · MUST · ts — No integrity scheme is applied unless given.

<a id="port.module.no-duty"></a>
**port.module.no-duty** · MUST · unchecked — A module adds no duty to a node: its deadlines are kernel timers its director sets, and its inputs arrive through the inbox like any other.

<a id="port.blobs.max"></a>
**port.blobs.max** · MUST · ts — `maxBlobBytes` is `MAX_BLOB_BYTES`, 64 MiB, unless the node is told otherwise.

<a id="port.blobs.max.stated"></a>
**port.blobs.max.stated** · MUST · ts — A put of over `maxBlobBytes` is refused before its bytes are read when it states its size.

<a id="port.blobs.max.unstated"></a>
**port.blobs.max.unstated** · MUST · ts — When a put states no size, the node passes its bytes to the store through `capped(bytes, max)`, which errors with `BlobTooLargeError` past the maximum.

Why: No store need know the maximum.

## wire

<a id="wire.codec.refused-400"></a>
**wire.codec.refused-400** · MUST · rows — A node answers a request its codec refuses 400.

<a id="wire.media.same"></a>
**wire.media.same** · MUST · ts — The answer comes back in the same media type its call said.

<a id="wire.media.unspoken"></a>
**wire.media.unspoken** · MUST · ts — There is no negotiation: a node answers a media type it does not speak 415 with no body, and a client that sent it picks another.

<a id="wire.media.json"></a>
**wire.media.json** · MUST · ts — Every node speaks JSON.

<a id="wire.codec.cbor.profile"></a>
**wire.codec.cbor.profile** · MUST · rows

| key         | when                                                      | answer                           | example                                                                 |
| ----------- | --------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------- |
| `definite`  | `cborCodec` encodes an array or an object                 | with a definite length           | `codec/cbor-encoded.jsonl#an-empty-array`                               |
| `integers`  | `cborCodec` encodes an integer of −(2^53 − 1) to 2^53 − 1 | in its shortest head             | `codec/cbor-encoded.jsonl#0`                                            |
| `floats`    | `cborCodec` encodes any other number                      | as a float64                     | `codec/cbor-encoded.jsonl#2-53-as-a-double`                             |
| `literals`  | `cborCodec` encodes `null`, `true` or `false`             | as the simple value 22, 21 or 20 | `codec/cbor-encoded.jsonl#null`                                         |
| `text`      | `cborCodec` encodes a string                              | as major type 3                  | `codec/cbor-encoded.jsonl#an-empty-string`                              |
| `keys`      | `cborCodec` encodes an object's keys                      | in the order JCS sorts them      | `codec/cbor-encoded.jsonl#an-object-s-keys-in-the-order-jcs-sorts-them` |
| `undefined` | `cborCodec` encodes a key whose value is undefined        | left out                         |                                                                         |

Example `codec/cbor-encoded.jsonl#0`:

```json
{ "given": 0, "answer": { "hex": "00" } }
```

<a id="wire.stored.json"></a>
**wire.stored.json** · MUST · ts — What is signed, hashed or stored stays JSON whatever codec carried it: the sealed canonical form, a spilled blob's content, the sizes an event is held to and every vector file.

<a id="wire.transport.server"></a>
**wire.transport.server** · MUST · types

Type: [`ServerTransport`](../../EXPORTS.md), [`Presented`](../../EXPORTS.md), [`Handle`](../../EXPORTS.md)

<a id="wire.transport.suite"></a>
**wire.transport.suite** · MUST · ts

| key            | when                                                                     | answer                                               |
| -------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `held-woken`   | `transportCases`: a held pull, when an input is pushed while it waits    | answers with the input                               |
| `held-aborted` | `transportCases`: a held call that is aborted                            | rejects with an `AbortError`                         |
| `door-held`    | `transportCases`: a held call whose credential is revoked while it waits | refused 401, the door judging it again as it answers |

<a id="wire.credential.every-call"></a>
**wire.credential.every-call** · MUST · ts — The credential rides every call and passes the door every time: a node keeps no session, no verdict and nothing else of a connection.

<a id="wire.credential.reconnect"></a>
**wire.credential.reconnect** · MUST · ts — A client that reconnects, to the same node process or another on the same stores, is answered as any caller (`reconnect-anywhere`).

<a id="wire.credential.presented"></a>
**wire.credential.presented** · MUST · ts — A node authenticates what was presented, never a connection.

<a id="wire.http.unknown-operation"></a>
**wire.http.unknown-operation** · MUST · rows — A path under `/ports/` or `/work/` that names no operation of the binding answers 404 "unknown operation".

<a id="wire.http.too-large"></a>
**wire.http.too-large** · MUST · rows — A request whose `Content-Length` is over the node's limit answers 413 before it is read.

<a id="wire.http.bytes.headers"></a>
**wire.http.bytes.headers** · MUST · ts — An answer with bytes carries `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.

<a id="wire.http.connection.calls"></a>
**wire.http.connection.calls** · MUST · ts — A connection carries any number of calls in turn, binding and operator calls alike, under any credentials, each judged on its own.

<a id="wire.http.connection.delimited"></a>
**wire.http.connection.delimited** · MUST · ts — Every answer is delimited by `Content-Length` or chunked transfer coding, never by closing the connection.

Why: so a client knows where one answer ends without waiting for the next.

<a id="wire.http.connection.kept"></a>
**wire.http.connection.kept** · MAY · unchecked — After a call the node keeps the connection for the next or closes it.

<a id="wire.ws.cancel"></a>
**wire.ws.cancel** · MUST · ts — A cancel abandons the call of that id, as a request that went away; its answer is not sent.

<a id="wire.ws.closes"></a>
**wire.ws.closes** · MUST · ts

| key           | when                                                                                      | answer                        |
| ------------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| `text`        | a connection sends a text message                                                         | the node closes it, code 1002 |
| `no-frame`    | a connection sends bytes that are no frame                                                | the node closes it, code 1002 |
| `data-over`   | a connection sends a data frame over 64 KiB                                               | the node closes it, code 1002 |
| `puts-unread` | a connection sends more bytes of puts than the node holds unread for it, the blob maximum | the node closes it, code 1008 |

Why (`puts-unread`): no frame slows a client that sends faster than the store reads.

<a id="wire.token.never-shown"></a>
**wire.token.never-shown** · MUST · ts — Tokens and their digests appear in no log, answer or error.

## blob

<a id="blob.store.every-node"></a>
**blob.store.every-node** · MUST · ts — Every node has a blob store, `ports.blobs`, in memory (`createBlobsMemory()`) when it is given none.

Why: so media and large values work with no configuration.

<a id="blob.spill.over"></a>
**blob.spill.over** · MUST · rows — Appending `run.started`, pushing an input, and taking any writer's append through `withSpill(store, blobs, spill?)`, the node spills every payload whose JCS is over `SpillOptions.over` bytes to the run's blobs.

<a id="blob.spill.before-seal"></a>
**blob.spill.before-seal** · MUST · ts — `withSpill` is the node's log store outside its seal: the node spills before it seals.

<a id="blob.spill.threshold"></a>
**blob.spill.threshold** · MUST · types — `SpillOptions.over` is `SPILL_OVER_BYTES` unless given; 0 spills every payload.

Type: [`SPILL_OVER_BYTES`](../../EXPORTS.md)

<a id="blob.spill.events"></a>
**blob.spill.events** · MUST · types

Type: [`spillEvents`](../../EXPORTS.md)

<a id="blob.one-run"></a>
**blob.one-run** · MUST · rows — A blob belongs to one run, and no blob name is in two runs' logs (`blob-name-one-run`).

<a id="blob.one-run.copy"></a>
**blob.one-run.copy** · MUST · ts — Whatever passes from one run to another, a child's input, a child's end, a fork's prefix, is a copy the node puts into the receiving run and salts anew.

Why: so erasing one run never reaches into another and each run's copy is erased with its own run.

<a id="blob.restore"></a>
**blob.restore** · MUST · rows — Only a node restoring a run's own blobs, from an export into a store of its own, puts them as stored so each keeps the name the run's log holds.

<a id="blob.spill.under-stays"></a>
**blob.spill.under-stays** · MUST · rows — A payload at or under the threshold stays in its event, and a run whose payloads all do names no blob: the log is as it was.

<a id="blob.bytes.node-names"></a>
**blob.bytes.node-names** · MUST · rows — The node, not the writer, salts and names a blob.

<a id="blob.bytes.listed"></a>
**blob.bytes.listed** · MUST · ts — Each event lists every descriptor it holds in `blobs` with its `mediaType` (`listingBytes`).

<a id="blob.bytes.not-held"></a>
**blob.bytes.not-held** · MUST · rows — A node refuses an event naming bytes its run does not hold at the size the descriptor states, `blob-not-held` (409 at the hub), writing nothing (`unheldBytes(blobs, runId, events)`).

<a id="blob.hand-off.bytes"></a>
**blob.hand-off.bytes** · MUST · ts — A child's input and a child's end that a run hands to another carry their bytes with them: the node copies each blob the value names into the receiving run before it appends (`handOff`), salted anew.

<a id="blob.hand-off.names-copy"></a>
**blob.hand-off.names-copy** · MUST · ts — The value the node hands over names the copy.

<a id="blob.hand-off.spilled"></a>
**blob.hand-off.spilled** · MUST · ts — A spilled value handed over is read filled from the sender and spilled again into the receiver.

Why: so a value of 1 MB handed to a child and back costs, each way, one read of 1 MB and 16 bytes checked against its name and one write of as many hashed to a new name.

## child

<a id="child.owed.start"></a>
**child.owed.start** · MUST · rows — start run `childRunId` with trigger `{ type: "parent", payload: { parentRunId, stepId?, input: { ref } } }`, the parent's `principal` and `labels` and the `directorHash`, `pool` and `scheduleToStartMs` of `child.spawned`, each where there is one.

Example `parse/valid.jsonl#a-run-started-by-a-parent-with-no-step`:

```json
{
  "given": {
    "v": 1,
    "runId": "kid",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "child",
      "trigger": {
        "type": "parent",
        "payload": { "parentRunId": "parent", "input": { "ref": "in" } }
      }
    }
  },
  "answer": "accepted"
}
```

<a id="child.owed.pool"></a>
**child.owed.pool** · MUST · rows — A child runs in the pool its `child.spawned` names, never its parent's.

<a id="child.owed.unserved"></a>
**child.owed.unserved** · MUST · rows — A child is ended by the node when no executor takes up its work in time, which its parent reads as the child's end.

<a id="child.owed.cancel"></a>
**child.owed.cancel** · MUST · rows — when the parent appends `child.cancelRequested`, or ends with the child live, asked or not, push to the child an `input.cancel` with `inputId: "_cancel"` (`CHILD_CANCEL`), origin `parent` and reason `"parent <parentRunId> cancelled"`.

<a id="child.owed.no-outliving"></a>
**child.owed.no-outliving** · MUST · rows — No child outlives its parent, whatever ended the parent and whoever wrote its end.

<a id="child.owed.end"></a>
**child.owed.end** · MUST · rows — when the child appends its terminal event, push to the parent an `input.childEnded` with `inputId: "_child-<hash>"`, `childRunId` and `end: ChildEnd = { status: ChildStatus; output?: { ref }; error?: Failure; usage?: SourceUsage[] }`.

<a id="child.end.once"></a>
**child.end.once** · MUST · rows — A child's end, pushed again, is appended once.

<a id="child.duties.signature"></a>
**child.duties.signature** · MUST · types

Type: [`nodeDuties`](../../EXPORTS.md)

<a id="child.duties.shape"></a>
**child.duties.shape** · MUST · types

Type: [`NodeDuties`](../../EXPORTS.md), [`PushDuty`](../../EXPORTS.md), [`AckDuty`](../../EXPORTS.md)

<a id="child.duties.lookup"></a>
**child.duties.lookup** · MUST · rows — `lookup(runId)` answers the state of the run's parent (`parentOf`) and of each child `childrenToLookUp(run)` names: every child listed without a status; an empty log, or none, is a run not yet started.

Example `duties/node.jsonl#a-run-with-an-empty-log-is-owed-nothing`:

```json
{
  "given": { "run": { "events": [] } },
  "answer": { "start": [], "push": [], "ack": [] }
}
```

<a id="child.duties.order"></a>
**child.duties.order** · MUST · rows — The rows of `nodeDuties`, in this order: as a parent, as a child, while the run is live, once the run has ended.

<a id="child.duties.start"></a>
**child.duties.start** · MUST · rows — As a parent, a child not yet started is started, unless the parent has ended.

Example `duties/node.jsonl#a-spawned-child-not-yet-started-is-started`:

```json
{
  "given": { "run": { "log": "parent-child", "length": 4, "events": [] } },
  "answer": {
    "start": [
      {
        "runId": "run-parent-summary",
        "directorRef": "summariser",
        "trigger": {
          "type": "parent",
          "payload": {
            "parentRunId": "run-parent",
            "stepId": "summarise",
            "input": { "ref": "text:Summarise the tides report." }
          }
        }
      }
    ],
    "push": [],
    "ack": []
  }
}
```

<a id="child.duties.forked"></a>
**child.duties.forked** · MUST · rows — As a parent, a child whose log names another `parentRunId` but the same `stepId` and `directorRef` is the child of the run this one was forked from, owed nothing by this one.

<a id="child.duties.stranger"></a>
**child.duties.stranger** · MUST · ts — A child whose log exists with another trigger or another `directorRef` is not the parent's, and `nodeDuties` throws rather than report its end or cancel it.

<a id="child.duties.report"></a>
**child.duties.report** · MUST · rows — As a parent, an ended child is reported to a live parent.

<a id="child.duties.cancel"></a>
**child.duties.cancel** · MUST · rows — As a parent, a live child whose parent asked to cancel it, or whose parent has ended, gets the cancel.

<a id="child.duties.as-child"></a>
**child.duties.as-child** · MUST · rows — As a child, the same duty read from the parent's side: its cancel while it is live, and its end once it has ended.

Why: a node that lists only live runs still passes the last cancel of a parent that has ended.

<a id="child.duties.timers-live"></a>
**child.duties.timers-live** · MUST · rows — While the run is live, the firing of each timer it holds unfired, with `notBefore` and `replaces`.

Example `duties/node.jsonl#a-timer-set-is-owed-its-firing-at-its-time`:

```json
{
  "given": { "run": { "log": "timers", "length": 5, "events": [] } },
  "answer": {
    "start": [],
    "push": [
      {
        "runId": "run-timers",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-deadline", "timerId": "deadline" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ],
    "ack": []
  }
}
```

<a id="child.duties.timers-ended"></a>
**child.duties.timers-ended** · MUST · rows — Once the run has ended, the firing of each timer it left unfired taken back.

Example `duties/node.jsonl#an-ended-run-s-unfired-timers-are-taken-back-and-none-is`:

```json
{
  "given": {
    "run": {
      "log": "timers",
      "length": 9,
      "events": [
        {
          "v": 1,
          "runId": "run-timers",
          "seq": 10,
          "id": "run-timers-e10",
          "at": "2026-11-24T10:00:12.000Z",
          "causationId": "run-timers-e7",
          "actor": { "executorId": "executor-a", "lease": 2 },
          "kind": "run.failed",
          "data": { "error": { "message": "gave up", "code": "deadline" } }
        }
      ]
    }
  },
  "answer": {
    "start": [],
    "push": [],
    "ack": [{ "runId": "run-timers", "inputId": "_timer-deadline" }]
  }
}
```

<a id="child.duties.idempotent"></a>
**child.duties.idempotent** · MUST · rows — Whatever the logs show is done (an input the receiver already holds) is left out, so the duties are idempotent.

Example `duties/node.jsonl#a-fired-timer-is-owed-nothing`:

```json
{
  "given": { "run": { "log": "timers", "length": 10, "events": [] } },
  "answer": { "start": [], "push": [], "ack": [] }
}
```

<a id="child.serve.signature"></a>
**child.serve.signature** · MUST · types

Type: [`serveDuties`](../../EXPORTS.md)

<a id="child.serve.order"></a>
**child.serve.order** · MUST · ts — `serveDuties` reads the states `nodeDuties` needs, then does each row: `node.start(duty, signal)` for a `StartDuty`, then the duties of the run it started.

<a id="child.serve.push"></a>
**child.serve.push** · MUST · rows — For a push, `node.ports.inbox.ack` of its input id first when it `replaces`, then `node.ports.inbox.push({ runId, input, notBefore }, signal)`, and for an `AckDuty`, `node.ports.inbox.ack` of its input id.

Example `duties/push-plan.jsonl#no-now-keeps-not-before`:

```json
{
  "given": {
    "owed": [
      {
        "runId": "p",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-t", "timerId": "t" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ]
  },
  "answer": {
    "push": [
      {
        "runId": "p",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-t", "timerId": "t" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ]
  }
}
```

<a id="child.serve.now"></a>
**child.serve.now** · MUST · rows — Given `now`, the node of one process on its own clock, `serveDuties` pushes only the rows whose `notBefore` has passed, as due.

Example `duties/push-plan.jsonl#not-yet-due`:

```json
{
  "given": {
    "owed": [
      {
        "runId": "p",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-t", "timerId": "t" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ],
    "now": 1795514459999
  },
  "answer": { "push": [], "nextAt": "2026-11-24T10:01:00.000Z" }
}
```

<a id="child.serve.resolves"></a>
**child.serve.resolves** · MUST · rows — `serveDuties` resolves what is owed.

Why: a node driving runs by hand learns the children it started without reading the parent again, and a node on its own clock when to call again.

<a id="child.serve.duty-node"></a>
**child.serve.duty-node** · MUST · types

Type: [`DutyNode`](../../EXPORTS.md)

<a id="child.serve.duty-node.parts"></a>
**child.serve.duty-node.parts** · MUST · types

Type: [`DutyNode`](../../EXPORTS.md)

Why: for a node that caches states or does more once a run exists.

<a id="child.serve.again"></a>
**child.serve.again** · MUST · rows — Calling `serveDuties` twice, or again after a crash, is harmless.

<a id="child.message.pushed"></a>
**child.message.pushed** · MUST · unchecked — The node that holds the sender then pushes to the receiver an `input.message` whose `inputId` is the sender's `messageId`, whose `principal` is the sender's run's `principal`, and whose message carries `fromRunId`, the sender's run id.

Why: a repeat is appended once, and the receiver reads who in its tree spoke.

## decision

<a id="decision.child-end"></a>
**decision.child-end** · MUST · rows — A child's end is not a decision: it reaches the parent as the input `input.childEnded`, which its node pushes (below).

<a id="decision.child-hash.started"></a>
**decision.child-hash.started** · MUST · rows — The node starts the child with `child.spawned.directorHash` (below).

Why: the children of a run kept on an old version start on the versions that version carries.

## director-version

<a id="director-version.in-flight.moves"></a>
**director-version.in-flight.moves** · MUST · ts — A run in flight moves to a new version at its next cause, recorded, unless its node keeps the old version in `previous`; a product chooses by what it deploys.

<a id="director-version.in-flight.stays"></a>
**director-version.in-flight.stays** · MUST · ts — A run in flight whose node keeps the old version in `previous` stays on it.

<a id="director-version.children"></a>
**director-version.children** · MUST · ts — The children of a run kept on an old version start on the versions that version carries.

Why: a `child.spawned` carries the hash of the child director its parent's director holds ([decision.child-hash](../common/decision.md#decision.child-hash)), and the node starts the child with it ([decision.child-hash.started](#decision.child-hash.started)).

<a id="director-version.sole.not-found"></a>
**director-version.sole.not-found** · MUST · rows — A node that is the sole executor (`failUnresolved`) fails a run whose ref it holds at no version with `director-not-found`.

<a id="director-version.sole.other-hashes"></a>
**director-version.sole.other-hashes** · MUST · ts — A node that is the sole executor refuses without writing a run whose ref it holds only at other hashes (`@corbits-experimental/core-local` throws that refusal from `run`).

## director

<a id="director.tools.in-process"></a>
**director.tools.in-process** · MAY · unchecked — A node in the same process may run a tool by what it carries rather than be given it again, as `@corbits-experimental/core-local`'s runtime does.

<a id="director.unheld.served"></a>
**director.unheld.served** · MUST · unchecked — A child its parent does not hold is served by whoever serves its ref in its pool (a worker whose credential serves the ref and lists the pool), not by the parent's executor.

## erase

<a id="erase.per-run"></a>
**erase.per-run** · MUST · rows — Erasure is per run and follows no edge: a parent, a child and a fork each hold their own copies ([blob.one-run](#blob.one-run)), and erasing one leaves the others whole.

<a id="erase.close-first"></a>
**erase.close-first** · MUST · rows — `eraseRun` closes the run's inbox and then its blob store (`inbox.close`, `blobs.close`), their content with them, before it appends the record, so no input pushed and no bytes put after the record are kept.

Example `verdicts/erase-run.jsonl#an-erase-of-an-ended-run-whose-values-all-left-their-events`:

```json
{
  "given": {
    "runId": "run-erased",
    "lease": { "held": 4 },
    "run": { "log": "erased-run", "length": 3, "events": [] },
    "principal": "operator:dana"
  },
  "answer": {
    "before": [{ "op": "inbox.close" }, { "op": "blobs.close" }],
    "append": {
      "expectedSeq": 3,
      "events": [
        { "kind": "values.erased", "data": { "principal": "operator:dana" } }
      ],
      "refused": { "code": "run-busy" }
    }
  }
}
```

Why: recorded first, an input pushed or bytes put between the record and the deletes outlived the erasure; closed first, a store refuses them for good, and a close that fails leaves no record, so a retry erases the run.

<a id="erase.record.append"></a>
**erase.record.append** · MUST · rows — Under the run's lease, at the head it read, the node appends `values.erased { values?: ValueRef[]; principal? }`, `principal` the caller it authenticated.

Example `parse/valid.jsonl#a-values-erased-naming-values`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-erased",
    "seq": 5,
    "id": "run-erased-x5",
    "at": "2026-11-24T10:00:30.000Z",
    "actor": { "executorId": "hub", "lease": 3 },
    "kind": "values.erased",
    "data": {
      "values": [
        { "seq": 1, "path": "/trigger/payload" },
        { "seq": 3, "path": "/output/ref" }
      ],
      "principal": "operator:dana"
    }
  },
  "answer": "accepted"
}
```

<a id="erase.record.head-moved"></a>
**erase.record.head-moved** · MUST · rows — A head that moved is `run-busy`.

Example `verdicts/erase-run.jsonl#an-erase-of-an-ended-run-whose-values-all-left-their-events`:

```json
{
  "given": {
    "runId": "run-erased",
    "lease": { "held": 4 },
    "run": { "log": "erased-run", "length": 3, "events": [] },
    "principal": "operator:dana"
  },
  "answer": {
    "before": [{ "op": "inbox.close" }, { "op": "blobs.close" }],
    "append": {
      "expectedSeq": 3,
      "events": [
        { "kind": "values.erased", "data": { "principal": "operator:dana" } }
      ],
      "refused": { "code": "run-busy" }
    }
  }
}
```

<a id="erase.covered.reads-absent"></a>
**erase.covered.reads-absent** · MUST · rows — From the record on every covered value reads absent whatever the blob store holds, and a fold drops it ([reading.absent](#reading.absent)).

<a id="erase.stopped.retry"></a>
**erase.stopped.retry** · MUST · rows — A retry closes the run's inbox and blob store again, deleting what is left, a dead writer's bytes included, without a second record.

Example `verdicts/erase-run.jsonl#an-erase-retried-after-its-record-was-appended-finds-the`:

```json
{
  "given": {
    "runId": "run-erased",
    "lease": { "held": 5 },
    "run": { "log": "erased-run", "length": 4, "events": [] }
  },
  "answer": { "reconcile": [{ "op": "inbox.close" }, { "op": "blobs.close" }] }
}
```

<a id="erase.record.node-only"></a>
**erase.record.node-only** · MUST · rows — Only the node appends the record (an executor's is refused at the door).

<a id="erase.whole.last"></a>
**erase.whole.last** · MUST · rows — A whole-run record is the run's last event: the node refuses every later append to it, a late outcome included (`RunErased` from its `withSpill`, 409 `run erased`, code `run-erased`, at a hub's door).

<a id="erase.whole.later-erase"></a>
**erase.whole.later-erase** · MUST · rows — A later `values.erased` naming values of a run erased whole records nothing and answers ok.

<a id="erase.bytes.read-absent"></a>
**erase.bytes.read-absent** · MUST · rows — A byte read of a blob a record covers (`blobs.get` and `blobs.stat`, a hub's blob route, an executor's `bytes.open`) answers absent from the record on, whatever the store still holds.

Why: the node reads its blobs through `withErasure`, which folds the run's records as its log grows.

<a id="erase.run.signature"></a>
**erase.run.signature** · MUST · types

Type: [`eraseRun`](../../EXPORTS.md)

<a id="erase.run.keeps-log"></a>
**erase.run.keeps-log** · MUST · rows — Every event of a run `eraseRun` erased, with the chain over it, stays as it was, so a signed log still verifies.

<a id="erase.run.values-inline"></a>
**erase.run.values-inline** · MUST · rows — `eraseRun` refuses, `values-inline`, a run any of whose value positions holds a non-empty value in its event rather than a blob.

Example `verdicts/erase-run.jsonl#an-erase-of-an-ended-run-holding-a-value-in-an-event-is`:

```json
{
  "given": {
    "runId": "run-parent",
    "lease": { "held": 3 },
    "run": { "log": "parent-child", "length": 7, "events": [] }
  },
  "answer": { "refused": { "code": "values-inline" } }
}
```

Why: that value could not go.

<a id="erase.run.inline-message"></a>
**erase.run.inline-message** · MUST · ts — The `values-inline` message counts them, names the first and the node's spill threshold, and says to delete the run or spill every value (`spill: { over: 0 }`) from a run's first event.

<a id="erase.run.inputs"></a>
**erase.run.inputs** · MUST · rows — `eraseRun` removes the run's undelivered inputs by closing its inbox (`inbox.close`), so an input pushed while it erased, or after, is refused rather than queued.

Example `verdicts/erase-run.jsonl#an-erase-of-an-ended-run-whose-values-all-left-their-events`:

```json
{
  "given": {
    "runId": "run-erased",
    "lease": { "held": 4 },
    "run": { "log": "erased-run", "length": 3, "events": [] },
    "principal": "operator:dana"
  },
  "answer": {
    "before": [{ "op": "inbox.close" }, { "op": "blobs.close" }],
    "append": {
      "expectedSeq": 3,
      "events": [
        { "kind": "values.erased", "data": { "principal": "operator:dana" } }
      ],
      "refused": { "code": "run-busy" }
    }
  }
}
```

<a id="erase.run.nothing-left"></a>
**erase.run.nothing-left** · MUST · rows — Once `eraseRun` has answered ok, no store holds a value or an input of the run, and an input pushed later is answered `no-such-run`.

<a id="erase.run.closed"></a>
**erase.run.closed** · MUST · rows — Once `eraseRun` has answered ok, the run's inbox refuses every push and its blob store every put, `run-closed`, for the stores' life, and no bytes of a put that ended after the erasure began are kept.

<a id="erase.delete-run.order"></a>
**erase.delete-run.order** · MUST · rows — `deleteRun(node, runId, signal?)` removes an ended run: its lease retired, then its inbox and blob store closed with their content (`inbox.close`, `blobs.close`), then its log.

Example `verdicts/delete-run.jsonl#a-delete-of-an-ended-run-retires-its-lease-first-then`:

```json
{
  "given": {
    "runId": "run-parent",
    "lease": { "held": 3 },
    "run": { "log": "parent-child", "length": 7, "events": [] }
  },
  "answer": {
    "reconcile": [
      { "op": "lease.retire" },
      { "op": "inbox.close" },
      { "op": "blobs.close" },
      { "op": "logStore.delete" }
    ]
  }
}
```

Why: a crash between them leaves a log without its content, never content without a log.

<a id="erase.lease-held"></a>
**erase.lease-held** · MUST · rows — `eraseRun` and `deleteRun` hold the run's lease for the change.

<a id="erase.removed"></a>
**erase.removed** · MUST · types

Type: [`Removed`](../../EXPORTS.md)

<a id="erase.refused"></a>
**erase.refused** · MUST · rows

| key            | when                                                                   | answer            | message                                   | example                                                                                  |
| -------------- | ---------------------------------------------------------------------- | ----------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `malformed-id` | `eraseRun` or `deleteRun` of a malformed id                            | `invalid-request` |                                           |                                                                                          |
| `busy`         | `eraseRun` or `deleteRun` while another executor holds the run's lease | `run-busy`        |                                           | `verdicts/delete-run.jsonl#a-delete-while-another-executor-holds-the-run-s-lease-is-run` |
| `no-log`       | `eraseRun` or `deleteRun` of a run with no log                         | `no-such-run`     |                                           | `verdicts/delete-run.jsonl#a-delete-of-an-id-with-no-log-deletes-what-was-put-or-queued` |
| `live`         | `eraseRun` or `deleteRun` of a run that has not ended                  | `run-live`        | `run <id> has not ended: cancel it first` | `verdicts/delete-run.jsonl#a-delete-of-a-run-that-has-not-ended-is-run-live-and-retires` |

Example `verdicts/delete-run.jsonl#a-delete-of-a-run-that-has-not-ended-is-run-live-and-retires`:

```json
{
  "given": {
    "runId": "run-parent",
    "lease": { "held": 3 },
    "run": { "log": "parent-child", "length": 4, "events": [] }
  },
  "answer": { "refused": { "code": "run-live" } }
}
```

<a id="erase.delete-run.no-log"></a>
**erase.delete-run.no-log** · MUST · rows — `deleteRun` of an id with no log first removes the blobs and queued inputs put under it for a start that never came (`blobs.delete`, `inbox.delete`), closing neither store, and answers `no-such-run` as for any id with no log.

Example `verdicts/delete-run.jsonl#a-delete-of-an-id-with-no-log-deletes-what-was-put-or-queued`:

```json
{
  "given": { "runId": "run-none", "lease": { "held": 1 } },
  "answer": {
    "refused": { "code": "no-such-run" },
    "reconcile": [{ "op": "blobs.delete" }, { "op": "inbox.delete" }]
  }
}
```

Why: its lease is not retired, so the id may yet start a run, whose inputs and bytes a closed store would refuse.

<a id="erase.forget"></a>
**erase.forget** · MUST · ts — `eraseRun`, `deleteRun` and `eraseValues` are given the node's `states` and forget what the node kept of the run (`RunStates.forget`) after every attempt on it, whether it answers ok, refuses or throws.

<a id="erase.delete-run.retires"></a>
**erase.delete-run.retires** · MUST · rows — `deleteRun` first retires the run's lease.

Example `verdicts/delete-run.jsonl#a-delete-of-an-ended-run-retires-its-lease-first-then`:

```json
{
  "given": {
    "runId": "run-parent",
    "lease": { "held": 3 },
    "run": { "log": "parent-child", "length": 7, "events": [] }
  },
  "answer": {
    "reconcile": [
      { "op": "lease.retire" },
      { "op": "inbox.close" },
      { "op": "blobs.close" },
      { "op": "logStore.delete" }
    ]
  }
}
```

<a id="erase.delete-run.stale-retire"></a>
**erase.delete-run.stale-retire** · MUST · rows — A `deleteRun` whose retire the lease answers `LeaseLost` (its lease ran out and another took the run) removes nothing and answers `run-busy`.

Why: a deleter whose lease lapsed would otherwise remove the content and log of a run that was never retired, whose id could then start again.

<a id="erase.delete-run.id-once"></a>
**erase.delete-run.id-once** · MUST · rows — A deleted run's id starts no run again.

<a id="erase.delete-run.half-way"></a>
**erase.delete-run.half-way** · MUST · rows — A delete that stops half way leaves a run nobody appends to.

Example `verdicts/delete-run.jsonl#a-delete-of-a-run-whose-lease-is-retired-and-whose-log-was`:

```json
{
  "given": { "runId": "run-parent", "lease": { "retired": true }, "head": 7 },
  "answer": {
    "reconcile": [
      { "op": "inbox.close" },
      { "op": "blobs.close" },
      { "op": "logStore.delete" }
    ]
  }
}
```

<a id="erase.retired"></a>
**erase.retired** · MUST · rows

| key           | when                                                                                          | answer        | example                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `log-left`    | `deleteRun` of a run whose lease is retired and whose log was left, removing whatever is left | ok            | `verdicts/delete-run.jsonl#a-delete-of-a-run-whose-lease-is-retired-and-whose-log-was`  |
| `no-log-left` | `deleteRun` of a run whose lease is retired and whose log is gone                             | `no-such-run` | `verdicts/delete-run.jsonl#a-delete-of-a-run-whose-lease-is-retired-and-whose-log-is`   |
| `erase`       | `eraseRun` of a run whose lease is retired                                                    | `run-deleted` | `verdicts/erase-run.jsonl#an-erase-of-a-run-whose-lease-is-retired-its-delete-begun-is` |

Example `verdicts/delete-run.jsonl#a-delete-of-a-run-whose-lease-is-retired-and-whose-log-was`:

```json
{
  "given": { "runId": "run-parent", "lease": { "retired": true }, "head": 7 },
  "answer": {
    "reconcile": [
      { "op": "inbox.close" },
      { "op": "blobs.close" },
      { "op": "logStore.delete" }
    ]
  }
}
```

<a id="erase.delete-run.live-retires-nothing"></a>
**erase.delete-run.live-retires-nothing** · MUST · rows — A delete refused for a live run retires nothing.

Example `verdicts/delete-run.jsonl#a-delete-of-a-run-that-has-not-ended-is-run-live-and-retires`:

```json
{
  "given": {
    "runId": "run-parent",
    "lease": { "held": 3 },
    "run": { "log": "parent-child", "length": 4, "events": [] }
  },
  "answer": { "refused": { "code": "run-live" } }
}
```

<a id="erase.values.signature"></a>
**erase.values.signature** · MUST · rows — `eraseValues(node, runId, values: ValueRef[], options?): Promise<Removed>` erases named values of a run, on an ended or a live run.

<a id="erase.values.record"></a>
**erase.values.record** · MUST · rows — Under the run's lease `eraseValues` appends the record naming those no record covers yet, then deletes their blobs, and changes no event.

<a id="erase.values.position-bytes"></a>
**erase.values.position-bytes** · MUST · rows — A position takes with it every bytes blob its event lists there, and the record names each by its blob beside the position.

<a id="erase.values.bytes-by-blob"></a>
**erase.values.bytes-by-blob** · MUST · rows — Bytes are named by their blob at any spill threshold: the descriptor stays in its event and means bytes of that type and size the run no longer holds.

Why: a descriptor is never filled back.

<a id="erase.values.refused"></a>
**erase.values.refused** · MUST · rows

| key             | when                                                                           | answer            | message                                                                | example                                                                                    |
| --------------- | ------------------------------------------------------------------------------ | ----------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `empty`         | `eraseValues` of an empty list                                                 | `invalid-request` |                                                                        |                                                                                            |
| `no-value`      | `eraseValues` naming a position that is not a value of the run                 | `invalid-request` |                                                                        | `verdicts/erase-values.jsonl#a-position-that-is-no-value-of-the-run-is-invalid-request`    |
| `inline`        | `eraseValues` naming a value that is in its event and not in a blob            | `invalid-request` | naming the node's spill threshold and the bytes it lists by their blob | `verdicts/erase-values.jsonl#a-value-held-in-its-event-not-in-a-blob-is-invalid-request`   |
| `unlisted-blob` | `eraseValues` naming a blob no event of the run lists as bytes                 | `invalid-request` |                                                                        | `verdicts/erase-values.jsonl#a-blob-no-event-of-the-run-lists-as-bytes-is-invalid-request` |
| `value-blob`    | `eraseValues` naming a spilled value's blob, which goes only with its position | `invalid-request` |                                                                        | `verdicts/erase-values.jsonl#a-spilled-value-s-blob-named-alone-is-invalid-request-it`     |

Example `verdicts/erase-values.jsonl#a-position-that-is-no-value-of-the-run-is-invalid-request`:

```json
{
  "given": {
    "runId": "run-erased",
    "lease": { "held": 4 },
    "run": { "log": "erased-run", "length": 3, "events": [] },
    "values": [{ "seq": 2, "path": "/directorRef" }]
  },
  "answer": { "refused": { "code": "invalid-request" } }
}
```

<a id="erase.values.in-use"></a>
**erase.values.in-use** · MUST · rows

| key            | when                                                                                                             | answer         | message              | example                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | -------------- | -------------------- | ------------------------------------------------------------------------------------------ |
| `held`         | `eraseValues` on a run that has not ended, for each named position its state holds                               | `value-in-use` | saying what holds it | `verdicts/erase-values.jsonl#on-a-run-that-has-not-ended-a-value-its-state-holds-is-value` |
| `held-bytes`   | `eraseValues` on a run that has not ended, for any position listing bytes the erasure takes that its state holds | `value-in-use` | saying what holds it | `verdicts/erase-values.jsonl#on-a-run-that-has-not-ended-bytes-a-turn-its-state-holds`     |
| `queued-bytes` | `eraseValues` on a run that has not ended, for bytes an input queued for the run names                           | `value-in-use` |                      | `verdicts/erase-values.jsonl#on-a-run-that-has-not-ended-bytes-an-input-queued-for-it`     |

Example `verdicts/erase-values.jsonl#on-a-run-that-has-not-ended-a-value-its-state-holds-is-value`:

```json
{
  "given": {
    "runId": "run-handoff",
    "lease": { "held": 3 },
    "run": { "log": "handoff-resalted", "length": 4, "events": [] },
    "values": [{ "seq": 1, "path": "/trigger/payload" }]
  },
  "answer": { "refused": { "code": "value-in-use" } }
}
```

Why (`queued-bytes`): its executor would append them and find them not held.

<a id="erase.values.copies"></a>
**erase.values.copies** · MUST · ts — Each copy of a content is its own value: erasing one erases no other, and the caller names each.

<a id="erase.unnamed"></a>
**erase.unnamed** · MUST · rows — `eraseUnnamed(node, runId, signal?): Promise<Removed>` deletes, under the run's lease, every blob of the run that no event and no queued input names.

<a id="erase.unnamed.refused-input"></a>
**erase.unnamed.refused-input** · MUST · unchecked — `eraseUnnamed` deletes the spilled values of an input an executor refused or acked unrecorded, which the input's queue entry named until then.

<a id="erase.unnamed.fence"></a>
**erase.unnamed.fence** · MUST · rows — Before `eraseUnnamed` reads the names it sends a fencing append under its lease, `run-busy` when that is `LeaseLost`.

Why: a lease is a store's only once it has appended, so without it a holder whose lease ran out could append an event naming a blob between the read and the delete.

<a id="erase.unnamed.records-nothing"></a>
**erase.unnamed.records-nothing** · MUST · rows — `eraseUnnamed` records nothing.

Why: what it takes was never a value of the run.

<a id="erase.unnamed.one-delete"></a>
**erase.unnamed.one-delete** · MUST · rows — `eraseUnnamed` deletes through one `blobs.delete({ runId, except })` naming every blob the log and the queue name.

<a id="erase.unnamed.ended-put"></a>
**erase.unnamed.ended-put** · MUST · rows — A put that ended and is not yet named goes.

Why: there is no clock to tell it from one abandoned, and no erasure of values can name it, since no event lists it.

<a id="erase.unnamed.many-inputs"></a>
**erase.unnamed.many-inputs** · MUST · rows — A run with more inputs queued than a node reads at once is refused `run-busy`.

<a id="erase.own.with-spill"></a>
**erase.own.with-spill** · MUST · ts — `withSpill` deletes the blobs it put for an append the store refused, whose retry spills anew under new names, and those of a spill that failed part way.

<a id="erase.own.push-input"></a>
**erase.own.push-input** · MUST · ts — `pushInput` deletes those it spilled for an input the inbox refused.

<a id="erase.own.settling"></a>
**erase.own.settling** · MUST · ts — A node settling a run deletes those the inputs it refuses had spilled.

<a id="erase.unnamed.node-none"></a>
**erase.unnamed.node-none** · MUST · unchecked — A node makes no unnamed blob of its own.

<a id="erase.fence-first"></a>
**erase.fence-first** · MUST · rows — Under the lease it acquired for `eraseRun`, `eraseValues`, `eraseUnnamed` or `deleteRun`, a node sends a fencing append to a run that has a log before reading it, answering `run-busy` and removing nothing if refused.

Why: a lease is the log store's only once it has appended, so without the fence an executor whose lease ran out could append an event naming a blob between the node's read and what it removes.

<a id="erase.stale-names-nothing"></a>
**erase.stale-names-nothing** · MUST · rows — Once `eraseRun` has answered ok, an append under a lease acquired before the erasure's is refused, so no event of the run names a blob the erasure deleted.

## event

<a id="event.depth.body"></a>
**event.depth.body** · MUST · rows — A node refuses a request body that deep with 400 before it walks it.

Why: so a reader in any language walks any value it takes on its stack.

<a id="event.depth.start"></a>
**event.depth.start** · MUST · rows — A start whose trigger would make `run.started` nest deeper is refused `invalid-request`.

<a id="event.integer.wire"></a>
**event.integer.wire** · MUST · rows — A node reads the number at each integer position as written, and refuses with 400 one that is not integral or not between 0 (or the position's own minimum) and 2^53 − 1, whatever the number reads as once parsed:

| written (`conformance/wire/integers.jsonl`) | the node    |
| ------------------------------------------- | ----------- |
| `9007199254740991` and `9007199254740991.4` | are read    |
| `9007199254740992` and `9007199254740993`   | are refused |
| `3.5`, `-1` and `1e400`                     | are refused |

## exec

<a id="exec.factory"></a>
**exec.factory** · MUST · unchecked — A node takes an `ExecutorFactory` and never needs to know which executor it makes.

```ts
type ExecutorFactory = (options: ExecutorOptions) => Executor;

interface ExecutorOptions<P extends ExecutorPorts = ExecutorPorts> {
  readonly executorId: ExecutorId;
  readonly ports: P & CheckedPorts<P>;
  readonly directors: (
    ref: string,
    hash?: string,
  ) => Promise<Director | undefined>;
  readonly failUnresolved?: (ref: string) => boolean; // only a node that is the sole executor
  readonly clock?: Clock; // stamps `at`
  readonly ids?: () => string; // mints event and intent ids
  readonly leaseTtlMs?: number;
  readonly lingerMs?: number; // how long a run at rest keeps its lease, waiting for an input
}

interface Executor {
  run(runId: RunId): Promise<RunResult>;
  stop(): Promise<void>;
}

// The storage ports' executor operations only: a remote
// binding carries no more, and a node's own ports pass as they stand.
type ExecutorPorts = {
  readonly logStore: Pick<LogStore, "append" | "read" | "head">;
  readonly lease: Pick<Lease, "acquire" | "renew" | "release">;
  readonly inbox: Pick<Inbox, "pull" | "ack">;
  readonly blobs?: Pick<Blobs, "put" | "get">;
} & Partial<Pick<Ports, DrivenPortName>> &
  ModulePorts; // { readonly [module: string]: unknown }

// The ports as written, checked: a protocol port under its own name, and
// under any other only the adapter of the module of that name.
type CheckedPorts<P> = {
  readonly [K in keyof P]: string extends K
    ? unknown
    : K extends keyof Ports
      ? P[K]
      : ModuleAdapter<K & string>;
};

type RunResult = {
  readonly status: RunOutcome;
  readonly head: number;
  readonly refusal?: Failure; // with "refused": why
};
type RunOutcome = "done" | "idle" | "busy" | "lost" | "unresolved" | "refused";
```

<a id="exec.resolve.fail-unresolved.node"></a>
**exec.resolve.fail-unresolved.node** · MUST · ts — A node sets `failUnresolved` only when no other executor serves its runs.

## fork

<a id="fork.unresolved-uncut"></a>
**fork.unresolved-uncut** · MUST · rows — The lone `run.failed` of an unresolved director ([log.append.cause-batch.unresolved](executor.md#log.append.cause-batch.unresolved)) also begins a batch; no fork has reason to cut before it, and [fork.cut](../common/fork.md#fork.cut) refuses it.

Example `verdicts/fork-cut.jsonl#compaction-failed-through-8`:

```json
{
  "given": {
    "run": { "log": "compaction-failed", "length": 9, "events": [] },
    "through": 8
  },
  "answer": { "refused": { "code": "invalid-request" } }
}
```

<a id="fork.signature"></a>
**fork.signature** · MUST · types

Type: [`forkRun`](../../EXPORTS.md), [`ForkRequest`](../../EXPORTS.md)

<a id="fork.starts"></a>
**fork.starts** · MUST · rows — `forkRun` starts run `runId` whose log is the first `through` events of `from`, appended at once at `expectedSeq: 0` under the new run's lease, as `startRun` does.

Example `verdicts/first-append.jsonl#a-fork-into-a-run-with-no-log-appends-the-prefix-at`:

```json
{
  "given": {
    "lease": { "held": 1 },
    "fresh": true,
    "first": { "log": "parent-child", "length": 7, "events": [] },
    "fork": true
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": [
        "run-parent-e1",
        "run-parent-e2",
        "run-parent-e3",
        "run-parent-e4",
        "run-parent-e5",
        "run-parent-e6",
        "run-parent-e7"
      ],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

<a id="fork.run-id"></a>
**fork.run-id** · MUST · rows — `runId` is minted with `node.ids`, a UUID unless given.

<a id="fork.copy.bare"></a>
**fork.copy.bare** · MUST · rows — Each event is copied bare, without `seq`, `prev` and `proof`, under the new `runId` with its `id` and `at` kept.

<a id="fork.copy.sealed"></a>
**fork.copy.sealed** · MUST · ts — The node's door seals the copy afresh for the new run.

<a id="fork.keeps-schedule"></a>
**fork.keeps-schedule** · MUST · rows — A copied `run.started` keeps `scheduleToStartMs`.

<a id="fork.released-unfinished"></a>
**fork.released-unfinished** · MUST · rows — The fork is released unfinished, and its work's wait counts from then.

Example `verdicts/first-append.jsonl#a-fork-into-a-run-with-no-log-appends-the-prefix-at`:

```json
{
  "given": {
    "lease": { "held": 1 },
    "fresh": true,
    "first": { "log": "parent-child", "length": 7, "events": [] },
    "fork": true
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": [
        "run-parent-e1",
        "run-parent-e2",
        "run-parent-e3",
        "run-parent-e4",
        "run-parent-e5",
        "run-parent-e6",
        "run-parent-e7"
      ],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

<a id="fork.refused"></a>
**fork.refused** · MUST · rows

| key            | when                                                                  | answer            | message                            | example                                               |
| -------------- | --------------------------------------------------------------------- | ----------------- | ---------------------------------- | ----------------------------------------------------- |
| `malformed-id` | `forkRun` from or into a malformed id                                 | `invalid-request` |                                    |                                                       |
| `cut`          | `forkRun` at a cut [fork.cut](../common/fork.md#fork.cut) refuses     | `invalid-request` | names the nearest cuts either side | `verdicts/fork-cut.jsonl#agent-answer-gate-through-2` |
| `same-run`     | `forkRun` into a `runId` equal to `from`                              | `invalid-request` |                                    |                                                       |
| `no-log`       | `forkRun` from a run that has no log                                  | `no-such-run`     |                                    |                                                       |
| `no-event`     | `forkRun` through a seq `from` has no event at                        | `not-found`       |                                    |                                                       |
| `exists`       | `forkRun`, as `startRequested`, into a `runId` that holds another log | `run-exists`      |                                    |                                                       |
| `deleted`      | `forkRun`, as `startRequested`, into a `runId` that was deleted       | `run-deleted`     |                                    |                                                       |
| `busy`         | `forkRun`, as `startRequested`, into a `runId` whose lease is held    | `run-busy`        |                                    |                                                       |

Example `verdicts/fork-cut.jsonl#agent-answer-gate-through-2`:

```json
{
  "given": {
    "run": { "log": "agent-answer-gate", "length": 18, "events": [] },
    "through": 2
  },
  "answer": { "refused": { "code": "invalid-request" } }
}
```

<a id="fork.blobs.copied"></a>
**fork.blobs.copied** · MUST · rows — Each blob a copied event names is copied into the new run's blobs and salted anew, and the copied event names the copy: no blob name is in two runs ([blob.one-run](#blob.one-run)).

<a id="fork.blobs.under-lease"></a>
**fork.blobs.under-lease** · MUST · rows — A blob is copied under the new run's lease once the new run is known to have no log.

<a id="fork.erased"></a>
**fork.erased** · MUST · rows — When a value of the prefix is erased, by a record or because its blob is gone, the fork is refused `not-found` (`run <id>'s value at seq <n> <path> is erased or not in the node's blob store: a run whose content was erased is not forked`).

Example `verdicts/fork-cut.jsonl#erased-run-through-1`:

```json
{
  "given": {
    "run": { "log": "erased-run", "length": 4, "events": [] },
    "through": 1
  },
  "answer": { "refused": { "code": "not-found" } }
}
```

<a id="fork.again"></a>
**fork.again** · MUST · rows — Forking the same cut into the same id again finds the copy in place (idempotent by event id) and answers ok.

Example `verdicts/first-append.jsonl#a-fork-into-a-run-that-has-a-log-still-sends-its-append-so-a`:

```json
{
  "given": {
    "lease": { "held": 2 },
    "fresh": false,
    "first": { "log": "parent-child", "length": 7, "events": [] },
    "fork": true
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": [
        "run-parent-e1",
        "run-parent-e2",
        "run-parent-e3",
        "run-parent-e4",
        "run-parent-e5",
        "run-parent-e6",
        "run-parent-e7"
      ],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

<a id="fork.children.not-copied"></a>
**fork.children.not-copied** · MUST · ts — Children are not copied: the copy's `children` view names the original's child runs, which remain the original's.

## format

<a id="format.v.fork"></a>
**format.v.fork** · MUST · unchecked — `forkRun` keeps each copied event's own `v`.

## gate

<a id="gate.check.signature"></a>
**gate.check.signature** · MUST · types — A node checks an answer before it pushes it.

Type: [`answerInput`](../../EXPORTS.md)

<a id="gate.check.accepted"></a>
**gate.check.accepted** · MUST · rows

Type: [`Accepted`](../../EXPORTS.md)

<a id="gate.check.refused"></a>
**gate.check.refused** · MUST · rows

| key          | when                                                                                                                     | answer            | message         | example                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------- | --------------- | ------------------------------------------------- |
| `not-open`   | `answerInput` when no gate `gateId` is open on the run                                                                   | `not-found`       |                 | `inputs/answer.jsonl#no-such-gate`                |
| `not-answer` | `answerInput` when `answer` is not a `GateAnswer`                                                                        | `invalid-request` | names the field | `inputs/answer.jsonl#a-malformed-image-block`     |
| `unfit`      | `answerInput` when `answer` does not fit the gate's type (an approval gate needs a `decision`, an answer gate `content`) | `invalid-request` |                 | `inputs/answer.jsonl#content-to-an-approval-gate` |
| `ended`      | `answerInput` once the run has ended, as `acceptInput` says                                                              | `run-ended`       |                 | `inputs/accept.jsonl#an-answer-to-an-ended-run`   |

<a id="gate.open-gates"></a>
**gate.open-gates** · MUST · rows — `openGates(states: RunState[]): OpenGate[]` lists the gates open on the live runs given, each as `OpenGate = GateView & { runId; parentRunId?; directorRef }` (`directorRef` the director of the run that asks).

Why: a node lists what waits on a person across a parent and its children, whose gates the parent's own `gates` view does not hold.

<a id="gate.open-gates.given"></a>
**gate.open-gates.given** · MUST · ts — Given its live runs (`RunStates.live`), `openGates` lists every gate a person may answer; given a run's tree (`RunStates.tree`), the gates of that run.

<a id="gate.principal.authenticated"></a>
**gate.principal.authenticated** · MUST · rows — `principal` is the record of who answered: a node that takes an answer from a caller sets `principal` to the principal it authenticated, replacing whatever the caller sent.

<a id="gate.principal.as-sent"></a>
**gate.principal.as-sent** · MUST · ts — A node that authenticates no one leaves `principal` as sent.

<a id="gate.principal.others"></a>
**gate.principal.others** · MUST · rows — `input.cancel`'s `principal` is the same record of who cancelled, `input.message`'s and `input.signal`'s of who sent them, a module input's wrapper-level `principal` of who sent it, and `run.started`'s of who started the run, under the same rule.

<a id="gate.principal.sigs"></a>
**gate.principal.sigs** · MUST · rows — The `sigs` beside a `principal` the node keeps as sent: they are the sender's claim beside the node's `principal`, for a reader to check.

## id

<a id="id.node-prefix.node-only"></a>
**id.node-prefix.node-only** · MUST · rows — An id beginning `_` is minted only by the node.

<a id="id.node-prefix.words"></a>
**id.node-prefix.words** · MUST · rows — The node spells its own ids as fixed words: `_cancel`, a timer's firing naming its timer and a child's end a hash of the child's id.

Example `names/node-inputs.jsonl#a-timer-firing`:

```json
{
  "given": { "of": "timer", "timerId": "reminder" },
  "answer": {
    "kind": "input.timer",
    "data": { "inputId": "_timer-reminder", "timerId": "reminder" }
  }
}
```

Why: a run's inbox keeps one input per id.

<a id="id.node-prefix.executor-event"></a>
**id.node-prefix.executor-event** · MUST · rows — A node refuses with 400 an executor's event whose id begins `_`.

<a id="id.node-prefix.operator-input"></a>
**id.node-prefix.operator-input** · MUST · rows — A node refuses with 400 an operator's input whose id begins `_`.

## input

<a id="input.message.typed"></a>
**input.message.typed** · MUST · unchecked — A typed message is delivered as the input of its type: plain mail as `input.message`, an answer as `input.answer`, any other kind as an input of a module the run's director declares.

<a id="input.principal"></a>
**input.principal** · MUST · rows — On every input, `principal` is who the node authenticated the sender as, absent when it authenticated nobody, and `sigs` is what that principal signed.

<a id="input.finer-finding"></a>
**input.finer-finding** · MAY · unchecked — A finer finding (why a signature did not hold, a key nobody knows) is the node's, which refuses the input or records the finding in its own module input's data.

<a id="input.id.from-source"></a>
**input.id.from-source** · MUST · rows — An input from outside carries its id from its source, and a node does not make one up for it.

<a id="input.id.node-mints"></a>
**input.id.node-mints** · MUST · ts — A node mints the id only of an input it builds for a call that is decided on once whatever its id, an operator's cancel or a gate's answer.

<a id="input.accept.signature"></a>
**input.accept.signature** · MUST · types

Type: [`acceptInput`](../../EXPORTS.md), [`Accepted`](../../EXPORTS.md)

<a id="input.accept.refused"></a>
**input.accept.refused** · MUST · rows — The first case that applies answers.

| #   | key             | when                                                                                                                                                                      | answer                    | message                        | example                                            |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------ | -------------------------------------------------- |
| 1   | `ended`         | `acceptInput` of any input once the run has its terminal event                                                                                                            | `run-ended`               | `run <id> has ended`           | `inputs/accept.jsonl#a-run-that-ended`             |
| 2   | `not-input`     | `acceptInput` of a value that is not a `NewInput`                                                                                                                         | `invalid-request`         | the message names the field    | `inputs/accept.jsonl#a-malformed-input`            |
| 3   | `node-only`     | `acceptInput` of an input only a node pushes: an `input.timer`, a child's end (`input.childEnded`), a parent's cancel (origin `parent`) and any input whose id begins `_` | `invalid-request`         | `<what> is the node's to push` | `inputs/accept.jsonl#a-timer-firing`               |
| 4   | `other-kind-id` | `acceptInput` of an input whose id another kind owns                                                                                                                      | `invalid-request`         |                                |                                                    |
| 5   | `signal-name`   | `acceptInput` of an `input.signal` whose `signalName` is a module input's kind (`awaitsInput(signalName)`)                                                                | `invalid-request`         |                                | `inputs/accept.jsonl#a-signal-named-like-an-input` |
| 6   | `answer`        | `acceptInput` of an `input.answer`                                                                                                                                        | what `answerInput` checks |                                | `inputs/answer.jsonl#content-to-an-approval-gate`  |

Example `inputs/accept.jsonl#a-malformed-input`:

```json
{
  "given": {
    "run": {
      "events": [
        {
          "v": 1,
          "runId": "run-views",
          "seq": 1,
          "id": "e1",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "executor-a", "lease": 1 },
          "kind": "run.started",
          "data": {
            "directorRef": "p",
            "trigger": { "type": "manual", "payload": null }
          }
        }
      ]
    },
    "input": { "kind": "input.cancel", "data": {} }
  },
  "answer": { "refused": { "code": "invalid-request" } }
}
```

Why (`ended`): nothing would ever take it.
Why (`node-only`): only the node whose timer fired pushes one, through its inbox, so no caller fires a timer early.

<a id="input.cancel-input.signature"></a>
**input.cancel-input.signature** · MUST · rows

Type: [`cancelInput`](../../EXPORTS.md)

<a id="input.cancel-input.refused"></a>
**input.cancel-input.refused** · MUST · rows — `cancelInput` is refused `invalid-request` (`reason must be non-empty`) for an empty reason and otherwise as `acceptInput` refuses it.

<a id="input.accept.unknown-module"></a>
**input.accept.unknown-module** · MUST · rows — `acceptInput` refuses a module input of a module the run does not declare with `unknown-module` (409 over HTTP) once the run has a `director.resolved`.

<a id="input.accept.before-resolved"></a>
**input.accept.before-resolved** · MUST · ts — Before its `director.resolved` the run declares nothing yet, so the input is accepted and queued, and the executor, which then knows the director, records it `input.refused` if the director does not carry its module.

<a id="input.accept.same-words"></a>
**input.accept.same-words** · MUST · ts — Every node refuses an input in the same words because each asks `acceptInput`.

<a id="input.push.signature"></a>
**input.push.signature** · MUST · types

Type: [`pushInput`](../../EXPORTS.md), [`InputNode`](../../EXPORTS.md)

<a id="input.push.find-run"></a>
**input.push.find-run** · MUST · rows — `pushInput` finds the run with `findRun(node, runId, signal?): Promise<Found>`, `Found = { ok: true; runId; state } | { ok: false; error }`:

| key            | when            | answer            | message            |
| -------------- | --------------- | ----------------- | ------------------ |
| `malformed-id` | a malformed id  | `invalid-request` | `run id: ...`      |
| `no-log`       | one with no log | `no-such-run`     | `no such run <id>` |

<a id="input.push.accept"></a>
**input.push.accept** · MUST · rows — `pushInput` applies `accept` (`acceptInput`, `answerInput` or `cancelInput` over the run's state).

<a id="input.push.answer-queued"></a>
**input.push.answer-queued** · MUST · ts — `pushInput` refuses an answer to a gate that an answer among the run's first 100 queued inputs already answers (`not-found`, `no open gate <gate> on run <id>: an answer to it is already queued`, read with a `pull`, which removes nothing).

<a id="input.push.principal"></a>
**input.push.principal** · MUST · rows — `pushInput` sets `principal` on the input when given (the caller the node authenticated; on an answer, the answer's `principal`).

<a id="input.push.inbox-refusal"></a>
**input.push.inbox-refusal** · MUST · ts — `pushInput` pushes what it accepted, answering the inbox's refusal when it refuses the input.

<a id="input.push.closed"></a>
**input.push.closed** · MUST · rows — `pushInput` answers `no-such-run` for an input whose run's inbox refuses it, or whose blob store refuses its spilled values, `run-closed` (the run was erased whole or deleted since it was read), keeping nothing of it.

Why: the erasure closes the stores before it records ([erase.close-first](#erase.close-first)), so a push that read the run before the record is refused by the store rather than taken back after it.

<a id="input.push.duties-closed"></a>
**input.push.duties-closed** · MUST · ts — A node's duty push to a run whose inbox or blob store refuses it `run-closed` is done, pushing nothing.

<a id="input.push.spills-first"></a>
**input.push.spills-first** · MUST · rows — With a blob store `pushInput` spills the input first, so the inbox holds it as stored.

<a id="input.push.too-large"></a>
**input.push.too-large** · MUST · unchecked — Without a blob store, an input that would make an event over `MAX_EVENT_BYTES` (its own size and 1 024 bytes for the envelope it will be given) is refused `too-large`, saying to give the node a blob store.

<a id="input.push.sigs-too-large"></a>
**input.push.sigs-too-large** · MUST · unchecked — Whatever the node, an input that would be over `MAX_EVENT_BYTES` with every payload spilled is refused `too-large`, saying that its `sigs` never leave the log.

<a id="input.push.every-node"></a>
**input.push.every-node** · MUST · ts — A local runtime and the hub both take every input with `pushInput`; [op.failure-of](#op.failure-of) says how each refusal answers over HTTP.

## integrity

<a id="integrity.seals.node-only"></a>
**integrity.seals.node-only** · MUST · ts — The node seals, at its door, and nothing else does.

<a id="integrity.seals.store"></a>
**integrity.seals.store** · MUST · ts — The node's log store is `withIntegrity` ([integrity.door.signature](#integrity.door.signature)) in front of the store, so every event the node admits is linked, and proven when its scheme signs, there, after the event the append's `expectedSeq` names.

Why: the node's log store is `withIntegrity` ([integrity.door.signature](#integrity.door.signature)) in front of the store.

<a id="integrity.seals.all-appends"></a>
**integrity.seals.all-appends** · MUST · ts — The node seals the hub's appends and every worker's alike, and a local runtime's (`createLocalRuntime({ integrity })`).

<a id="integrity.key.one"></a>
**integrity.key.one** · MUST · unchecked — A node that signs has one node key, and only the node's processes hold it: the hub, or the local runtime.

<a id="integrity.door.signature"></a>
**integrity.door.signature** · MUST · types

Type: [`withIntegrity`](../../EXPORTS.md)

<a id="integrity.door.seals"></a>
**integrity.door.seals** · MUST · ts — The door reads the event at `expectedSeq`, seals the batch with `scheme.seal` after it, and hands it to the store.

Why: written events never change.

<a id="integrity.door.sealed"></a>
**integrity.door.sealed** · MUST · ts — A batch in which any event carries `prev` or `proof` is `ChainBroken`, and nothing of it is written.

Why: only the door seals, so an event proven for one run is never replayed into another.

<a id="integrity.door.passes.fencing"></a>
**integrity.door.passes.fencing** · MUST · ts — A fencing append passes to the store.

<a id="integrity.door.passes.malformed"></a>
**integrity.door.passes.malformed** · MUST · ts — A malformed append passes to the store.

Why: the store refuses a malformed append in its own words.

<a id="integrity.door.retry.sealed"></a>
**integrity.door.retry.sealed** · MUST · ts — A retry of the same bare events is sealed again after the same head.

<a id="integrity.door.behind"></a>
**integrity.door.behind** · MUST · ts — When the event at `expectedSeq` is not there the head is behind, and the store never sees the append's events: the door sends the store a fencing append with the request's lease instead.

Why: another writer may put that event there before they would land.

<a id="integrity.door.behind.answer"></a>
**integrity.door.behind.answer** · MUST · ts — When the head is behind the door answers `LeaseLost` when the store does, and `SequenceConflict` otherwise, as the store would have.

<a id="integrity.door.answer"></a>
**integrity.door.answer** · MUST · ts — An append's answer is the store's, `{ ok, head, owed? }` or an error: it never carries the events as sealed.

## log

<a id="log.append.run-id-once"></a>
**log.append.run-id-once** · MUST · rows — On a node, once a run is deleted (`deleteRun` retires the run's lease, [erase.delete-run.retires](#erase.delete-run.retires)), a start or a fork under that id is refused `run-deleted` (`run <id> was deleted: a run id is used once`).

Why: `deleteRun` retires the run's lease ([erase.delete-run.retires](#erase.delete-run.retires)).

<a id="log.append.run-id-kept"></a>
**log.append.run-id-kept** · MUST · unchecked — A run id is not a name to reuse, and the node keeps it after the run is deleted, so it should carry no personal data.

<a id="log.append.bounded.blobs"></a>
**log.append.bounded.blobs** · MUST · ts — A value larger than `MAX_EVENT_BYTES` travels in the run's blobs.

<a id="log.append.bounded.too-large"></a>
**log.append.bounded.too-large** · MUST · ts — With no blob store, what would be larger is refused `too-large` before it is written, saying to give the node one.

<a id="log.append.answers.chain-first"></a>
**log.append.answers.chain-first** · MUST · ts — A node's door, `withIntegrity`, answers `ChainBroken` before any of the answers of [log.append.answers](log-store.md#log.append.answers).

<a id="log.read.follow"></a>
**log.read.follow** · MUST · types

Type: [`followEvents`](../../EXPORTS.md)

<a id="log.read.follow.pages"></a>
**log.read.follow.pages** · MUST · ts — `followEvents` yields the events from `fromSeq` (1 unless given) in pages of `limit`, then each as it is appended.

<a id="log.read.follow.ends"></a>
**log.read.follow.ends** · MUST · ts — `followEvents` ends after the terminal event (an outcome logged after it is not yielded) or once `signal` has fired, checked between reads so it ends rather than fails.

<a id="log.read.follow.wait"></a>
**log.read.follow.wait** · MUST · ts — When `followEvents` has read everything it calls `wait(): Promise<void>`, which the node resolves on its next append to the run, a poll, or `signal`, and reads again.

<a id="log.read.follow.armed"></a>
**log.read.follow.armed** · MUST · ts — `followEvents` arms `wait` before it checks the head, so an append in between is never missed.

<a id="log.read.follow.no-chain"></a>
**log.read.follow.no-chain** · MUST · unchecked — `followEvents` holds no promise chain per wait, so a run followed for hours costs no more than one followed for a second.

## module

<a id="module.ports.checked"></a>
**module.ports.checked** · MUST · types

Type: [`CheckedPorts`](../../EXPORTS.md)

<a id="module.ports.no-compile"></a>
**module.ports.no-compile** · MUST · unchecked — A misspelt port, a plain object or another module's adapter in a node's `ports` (`CheckedPorts<P>`) does not compile.

## party

<a id="party.table.node"></a>
**party.table.node** · MUST · ts — A node keeps a table of the party ids it deals with.

<a id="party.run-id"></a>
**party.run-id** · MUST · ts — A checking node requires the request's id as the run id and refuses a start under any other.

<a id="party.repeat"></a>
**party.repeat** · MUST · ts — A repeat of a request is refused `run-exists` while the run's log is kept and `run-deleted` after it was deleted ([log.append.run-id-once](#log.append.run-id-once)), with nothing remembered by the application or the door.

Why: a node uses a run id once ([log.append.run-id-once](#log.append.run-id-once)).

<a id="party.door"></a>
**party.door** · MUST · ts — The door is the node's `authenticate`: it checks a start or an answer as a reader does and gives the party's id as the caller's, or refuses, saying why.

<a id="party.door.version"></a>
**party.door.version** · MUST · ts — The door refuses a start whose `directorHash` is not the hash of the director the node would start for its `directorRef`.

<a id="party.door.unknown-party"></a>
**party.door.unknown-party** · MUST · ts — The door refuses a start or an answer whose party id its node's table does not hold, `it is from a party this node does not deal with`, after the signatures hold.

<a id="party.door.retire"></a>
**party.door.retire** · MUST · ts — A node retires a party's keys by dropping their row.

<a id="party.limits.until"></a>
**party.limits.until** · MUST · unchecked — `id.until` is judged against a time the node stamps.

<a id="party.limits.replay"></a>
**party.limits.replay** · MUST · ts — The node that keeps a deleted run's id is the one that refuses its replay; a node whose lease store is wiped or replaced has forgotten it.

## readers

<a id="readers.report.every-node"></a>
**readers.report.every-node** · MUST · ts — Every node reports a run with `runReport`, so a local runtime and the hub agree on it by construction.

<a id="readers.report.unserved"></a>
**readers.report.unserved** · MAY · unchecked — A node that knows which directors its executors serve may report a running run whose report is not settled, and whose tree has a director no executor serves, as `waitingOn: "executor"` (the hub does).

<a id="readers.report.unserved.addresses"></a>
**readers.report.unserved.addresses** · MUST · rows — A report of `waitingOn: "executor"` holds each such run's address in `unserved`, once per ref and pool.

<a id="readers.report.presence-advice"></a>
**readers.report.presence-advice** · MUST · unchecked — `"executor"` and `unserved` are for a person to read, and no node's `run` returns or branches on them.

Why: Presence is advice: an executor may connect a moment later.

## reading

<a id="reading.fill"></a>
**reading.fill** · MUST · ts — `fillEvents(blobs, runId, events, signal?): Promise<{ events; absent: AbsentValue[] }>` puts back each spilled value whose blob is held, after reading its stored form and checking it hashes to its name.

<a id="reading.fill.hash"></a>
**reading.fill.hash** · MUST · ts — `fillEvents` throws when a blob's stored form does not hash to its name.

<a id="reading.absent"></a>
**reading.absent** · MUST · ts — `fillEvents` lists each value it could not put back, or that a `values.erased` record covers whatever the store holds, `AbsentValue = { seq?; kind; path; blob }`, which stays empty.

<a id="reading.absent-values"></a>
**reading.absent-values** · MUST · types

Type: [`absentValues`](../../EXPORTS.md)

<a id="reading.filled-log"></a>
**reading.filled-log** · MUST · types

Type: [`filledLog`](../../EXPORTS.md), [`LogReader`](../../EXPORTS.md)

<a id="reading.record-follows"></a>
**reading.record-follows** · MUST · ts — A record follows what it covers, so a read that stops before the run's head reads the rest of the log for records.

<a id="reading.refold"></a>
**reading.refold** · MUST · rows — A state a process kept folds again from the start when it next reads a record, so a value reads absent in every process of a node from the moment its record is appended.

<a id="reading.through"></a>
**reading.through** · MUST · ts — A node reads states, views and streams through `filledLog`, and `readRun` lists what is absent.

## run

<a id="run.principal.started"></a>
**run.principal.started** · MUST · ts — On `run.started`, `principal` is who started the run, which a node stamps as it stamps an answer's `principal`.

<a id="run.labels.reserved"></a>
**run.labels.reserved** · MUST · rows — A label beginning `run.` is the node's: a start naming one is refused `invalid-request`.

<a id="run.trigger.parent"></a>
**run.trigger.parent** · MUST · rows — A trigger of type `parent` is the node's, for the children it starts: a start an operator asks for naming one is refused `invalid-request`.

Why: a run's parent is read from its trigger: the `parentRunId` its tools are given ([port.ops.context](adapter.md#port.ops.context)) and the bytes it is handed from that run.

<a id="run.labels.root"></a>
**run.labels.root** · MUST · rows — The node adds `run.root`, the run's own id, to every root start, beside and not counted among the 16.

<a id="run.child.copies"></a>
**run.child.copies** · MUST · rows — A node copies `principal` and `labels` to every child it starts.

<a id="run.lineage.root"></a>
**run.lineage.root** · MUST · rows — A fork copies `run.started` whole (`fork.copies-started`), so every run of a lineage, its children, forks and their children, carries the root's `run.root`: one list by that label finds them all ([hub.runs.lineage](hub.md#hub.runs.lineage)).

<a id="run.port-calls.told"></a>
**run.port-calls.told** · MUST · ts — Every port call of the run is told its `principal` and `labels`.

<a id="run.pool.offered"></a>
**run.pool.offered** · MUST · rows — A node that holds runs for several executors offers a run in a pool only to one whose credential lists that pool, and a run with none to any that serves its ref.

Example `hub/executor-access.jsonl#a-pooled-run-is-no-such-run-to-a-credential-that-lists-no`:

```json
{
  "given": {
    "credential": { "id": "lab-worker", "serves": ["render"] },
    "call": { "operation": "log-store.read", "body": { "runId": "render-1" } },
    "facts": {
      "run": { "directorRef": "render", "pool": "lab", "head": 4 },
      "holder": {
        "executorId": "lab-worker",
        "lease": 3,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="run.pool.local"></a>
**run.pool.local** · MUST · ts — A node that runs every run itself, as `@corbits-experimental/core-local` does, records `pool` and runs the run all the same.

<a id="run.unserved.no-bound"></a>
**run.unserved.no-bound** · MUST · rows — A run without `scheduleToStartMs` waits however long, until a cancel is queued.

Example `duties/unserved.jsonl#a-run-with-no-bound-is-owed-no-end-however-long-its-start`:

```json
{
  "given": {
    "run": { "log": "timers", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 86400000 } }
  },
  "answer": { "append": [], "ack": [] }
}
```

<a id="run.unserved.cancel-bound"></a>
**run.unserved.cancel-bound** · MUST · rows — Once a cancel is queued, the work of a run without `scheduleToStartMs` is bounded by `CANCEL_SCHEDULE_TO_START_MS`, 5 000 ms.

Type: [`CANCEL_SCHEDULE_TO_START_MS`](../../EXPORTS.md)

Example `duties/unserved.jsonl#a-cancel-queued-on-a-run-with-no-bound-waits-under-cancel`:

```json
{
  "given": {
    "run": { "log": "timers", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "waiting": { "waitedMs": 4999 },
      "inputs": [
        {
          "kind": "input.cancel",
          "data": {
            "inputId": "operator-cancel-1",
            "reason": "operator stopped the run",
            "origin": "operator",
            "principal": "operator"
          }
        }
      ]
    }
  },
  "answer": { "append": [], "ack": [] }
}
```

Why: so every run can be ended, and then erased; far past an executor's own pickup, which takes the cancel itself, and short enough that erasing waits only seconds beyond a dead holder's lease TTL.

<a id="run.unserved.work"></a>
**run.unserved.work** · MUST · rows — The run's work is its start undecided (its log holds `run.started` alone), an intent in flight under no lease, or an input deliverable that is not stale.

Example `duties/unserved.jsonl#a-start-no-executor-took-within-its-bound-is-failed-schedule`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 30000 } }
  },
  "answer": {
    "append": [{ "kind": "run.failed", "code": "schedule-to-start-exceeded" }],
    "ack": []
  }
}
```

<a id="run.unserved.stale"></a>
**run.unserved.stale** · MUST · rows — A stale input is a redelivery of one the log holds, or a firing the run no longer waits on.

Example `duties/unserved.jsonl#a-timer-s-firing-the-run-no-longer-waits-on-is-stale-and-no`:

```json
{
  "given": {
    "run": { "log": "cancel-unserved", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "waiting": { "waitedMs": 86400000 },
      "inputs": [
        {
          "kind": "input.timer",
          "data": { "inputId": "_timer-nudge", "timerId": "nudge" }
        }
      ]
    }
  },
  "answer": { "append": [], "ack": ["_timer-nudge"] }
}
```

<a id="run.unserved.idle"></a>
**run.unserved.idle** · MUST · rows — A lease abandoned with nothing pending is no work: a worker killed while it lingered on an idle run, or a start retried on a run that exists, leaves a run that waits on nobody.

Example `duties/unserved.jsonl#a-lease-abandoned-with-nothing-pending-is-no-work`:

```json
{
  "given": {
    "run": { "log": "cancel-unserved", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "abandoned": { "waitedMs": 86400000 },
      "inputs": []
    }
  },
  "answer": { "append": [], "ack": [] }
}
```

<a id="run.unserved.wait"></a>
**run.unserved.wait** · MUST · unchecked — The work's wait is counted on the stores' own clocks: since the run's lease was abandoned (`Lease.abandoned`'s `waitedMs`) for a start or an intent, and since the oldest such input was deliverable (`Inbox.waiting`'s) for an input.

Why: so nodes whose clocks differ agree.

<a id="run.unserved.settles"></a>
**run.unserved.settles** · MUST · rows — When no lease is held and the work has waited at least `scheduleToStartMs`, the node settles the run (`settleUnserved`).

Example `duties/unserved.jsonl#a-start-no-executor-took-within-its-bound-is-failed-schedule`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 30000 } }
  },
  "answer": {
    "append": [{ "kind": "run.failed", "code": "schedule-to-start-exceeded" }],
    "ack": []
  }
}
```

<a id="run.unserved.settle.lease"></a>
**run.unserved.settle.lease** · MUST · rows — Settling, the node acquires the run's lease as a node, pulls the inputs due, and acks those that are stale, unrecorded.

Example `duties/unserved.jsonl#a-timer-s-firing-the-run-no-longer-waits-on-is-stale-and-no`:

```json
{
  "given": {
    "run": { "log": "cancel-unserved", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "waiting": { "waitedMs": 86400000 },
      "inputs": [
        {
          "kind": "input.timer",
          "data": { "inputId": "_timer-nudge", "timerId": "nudge" }
        }
      ]
    }
  },
  "answer": { "append": [], "ack": ["_timer-nudge"] }
}
```

<a id="run.unserved.settle.judges-again"></a>
**run.unserved.settle.judges-again** · MUST · ts — Under its lease the node judges again: the run's abandonment counts only while its lease is the one after the abandoned one, and an input's wait is read again once the stale ones are gone (`unservedVerdict`, vectors `conformance/duties/unserved.jsonl`).

<a id="run.unserved.end.cancelled"></a>
**run.unserved.end.cancelled** · MUST · rows — If work has still waited past the bound and a cancel is queued, the node appends at the run's head the queued `input.cancel`, as it was pulled, then `run.cancelled` caused by it.

Example `duties/unserved.jsonl#a-cancel-waiting-past-the-bound-ends-the-run-the-node`:

```json
{
  "given": {
    "run": { "log": "cancel-unserved", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "waiting": { "waitedMs": 35000 },
      "inputs": [
        {
          "kind": "input.cancel",
          "data": {
            "inputId": "operator-cancel-1",
            "reason": "operator stopped the run",
            "origin": "operator",
            "principal": "operator"
          }
        }
      ]
    }
  },
  "answer": {
    "append": [
      { "kind": "input.cancel", "inputId": "operator-cancel-1" },
      { "kind": "run.cancelled" }
    ],
    "ack": ["operator-cancel-1"]
  }
}
```

<a id="run.unserved.end.failed"></a>
**run.unserved.end.failed** · MUST · rows — If work has still waited past the bound and no cancel is queued, the node appends at the run's head `run.failed` with `{ code, message }`, caused by `run.started`, whose bound it keeps.

Example `duties/unserved.jsonl#a-start-no-executor-took-within-its-bound-is-failed-schedule`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 30000 } }
  },
  "answer": {
    "append": [{ "kind": "run.failed", "code": "schedule-to-start-exceeded" }],
    "ack": []
  }
}
```

<a id="run.unserved.end.refuses"></a>
**run.unserved.end.refuses** · MUST · rows — After the run's end the node appends `input.refused` `run-ended` for every other input it pulled but a timer's firing.

<a id="run.unserved.end.timer"></a>
**run.unserved.end.timer** · MUST · rows — The end lets go of the timer, so its firing is stale and records nothing.

<a id="run.unserved.after.acks"></a>
**run.unserved.after.acks** · MUST · rows — After the end the node acks what it pulled and deletes the blobs that the inputs it refused had spilled and no event names ([erase.own.settling](#erase.own.settling)).

<a id="run.unserved.after.duties"></a>
**run.unserved.after.duties** · MUST · rows — The node serves the duties the end owes: a parent hears of a child ended so as of any other end.

<a id="run.unserved.after.release"></a>
**run.unserved.after.release** · MUST · rows — The node then releases the lease finished: intents in flight stay so in the log.

<a id="run.unserved.ended-inputs"></a>
**run.unserved.ended-inputs** · MUST · rows — An ended run's inputs queued past the bound are refused `run-ended` too.

Example `duties/unserved.jsonl#an-ended-run-s-inputs-queued-past-the-bound-are-refused-and`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 2, "events": [] },
    "seen": {
      "held": false,
      "waiting": { "waitedMs": 30000 },
      "inputs": [
        {
          "kind": "input.signal",
          "data": {
            "inputId": "hub-signal-1",
            "signalName": "note",
            "signalId": "signal-note-1",
            "payload": null
          }
        }
      ]
    }
  },
  "answer": {
    "append": [
      {
        "kind": "input.refused",
        "inputId": "hub-signal-1",
        "code": "run-ended"
      }
    ],
    "ack": ["hub-signal-1"]
  }
}
```

<a id="run.unserved.leaves"></a>
**run.unserved.leaves** · MUST · rows — Anything else the node leaves, releasing the lease unfinished while work remains.

Example `duties/unserved.jsonl#a-start-that-has-waited-less-than-its-bound-is-owed-nothing`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 29999 } }
  },
  "answer": { "append": [], "ack": [] }
}
```

<a id="run.unserved.code.not-taken"></a>
**run.unserved.code.not-taken** · MUST · rows — `schedule-to-start-exceeded` fails a run whose log is `run.started` alone, so it is only ever at seq 2 ([transition.unserved-codes](../common/transition.md#transition.unserved-codes)).

Example `duties/unserved.jsonl#a-start-no-executor-took-within-its-bound-is-failed-schedule`:

```json
{
  "given": {
    "run": { "log": "start-deadline-exceeded", "length": 1, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 30000 } }
  },
  "answer": {
    "append": [{ "kind": "run.failed", "code": "schedule-to-start-exceeded" }],
    "ack": []
  }
}
```

Why: no executor took the run, and starting it again elsewhere is exact.

<a id="run.unserved.code.taken"></a>
**run.unserved.code.taken** · MUST · rows — `unserved-after-start` fails any other, so it is never at seq 2 ([transition.unserved-codes](../common/transition.md#transition.unserved-codes)).

Example `duties/unserved.jsonl#an-intent-in-flight-under-no-lease-past-the-bound-fails-the`:

```json
{
  "given": {
    "run": { "log": "unserved-after-start", "length": 3, "events": [] },
    "seen": { "held": false, "abandoned": { "waitedMs": 31000 } }
  },
  "answer": {
    "append": [{ "kind": "run.failed", "code": "unserved-after-start" }],
    "ack": []
  }
}
```

Why: an executor took the run and left it, and an intent it issued may have acted with no outcome in the log, so only work safe to do twice is done again.

<a id="run.unserved.code.fork"></a>
**run.unserved.code.fork** · MUST · unchecked — A fork whose prefix no executor ever took ends with `unserved-after-start`; it is true of the prefix.

<a id="run.unserved.code.node-only"></a>
**run.unserved.code.node-only** · MUST · rows — Only the node gives either code: a node's door refuses an executor's append of `run.failed` with one.

<a id="run.unserved.race"></a>
**run.unserved.race** · MUST · rows — An executor appending at the same head wins the same fence instead, and the node's append is then refused as a sequence conflict.

<a id="run.unserved.when.claim"></a>
**run.unserved.when.claim** · MUST · ts — A node settles a run on the path it offers work by (any claim), whether or not the claimant may take the run.

<a id="run.unserved.when.routes"></a>
**run.unserved.when.routes** · MUST · ts — A node settles a run on the routes that cancel, erase and delete the run they name ([hub.erase.settles](hub.md#hub.erase.settles)).

<a id="run.unserved.when.never-read"></a>
**run.unserved.when.never-read** · MUST · rows — A node never settles a run on a read.

<a id="run.sigs.written"></a>
**run.sigs.written** · MUST · rows — A node writes what it was given (`StartRequest.sigs`, `StartOptions.sigs`, `CancelRequest.sigs`, an answer's `sigs`, an input's `sigs`, `InputOptions.sigs`), and stamps `principal` as ever.

<a id="run.sigs.claim"></a>
**run.sigs.claim** · MUST · rows — `sigs` present is a claim, not a check: a node with no door that checks it stores what its caller sent.

<a id="run.sigs.too-large"></a>
**run.sigs.too-large** · MUST · ts — `sigs` that leave a `run.started` or an input over `MAX_EVENT_BYTES` are refused `too-large` saying so.

Why: no blob store makes room for them.

<a id="run.start.alone"></a>
**run.start.alone** · MUST · rows — A node starts a run by appending `run.started` alone, at `seq` 1, with `startRun(node: StartNode, duty: StartDuty, signal?): Promise<StartResult>`.

<a id="run.start.node"></a>
**run.start.node** · MUST · types

Type: [`StartNode`](../../EXPORTS.md)

<a id="run.start.node.stamps"></a>
**run.start.node.stamps** · MUST · ts — A `StartNode` stamps `at` with the time now and mints the event's `id` as a UUID unless given.

<a id="run.start.node.lease-ttl"></a>
**run.start.node.lease-ttl** · MUST · rows — A `StartNode` holds the lease 5 s unless given.

<a id="run.start.node.executor-options"></a>
**run.start.node.executor-options** · MUST · types

Type: [`StartNode`](../../EXPORTS.md), [`ExecutorOptions`](../../EXPORTS.md)

<a id="run.start.duty"></a>
**run.start.duty** · MUST · types

Type: [`StartDuty`](../../EXPORTS.md)

<a id="run.start.order"></a>
**run.start.order** · MUST · rows — `startRun` acquires the run's lease as `executorId`, and only once the run is known to have no log spills the trigger's payload and appends at `expectedSeq: 0` with the lease.

<a id="run.start.refused-keeps-nothing"></a>
**run.start.refused-keeps-nothing** · MUST · rows — A start that is refused keeps nothing for the run.

Example `verdicts/first-append.jsonl#a-start-of-a-run-that-has-a-log-makes-nothing-answers-exists`:

```json
{
  "given": { "lease": { "held": 2 }, "fresh": false },
  "answer": { "answer": "exists", "release": { "unfinished": true } }
}
```

<a id="run.start.bare"></a>
**run.start.bare** · MUST · ts — `startRun` appends `run.started` bare; a node that seals has `withIntegrity` as its `logStore`, which seals it.

<a id="run.start.release"></a>
**run.start.release** · MUST · rows — `startRun` releases the lease whatever happened, even once `signal` has fired.

<a id="run.start.release.unfinished"></a>
**run.start.release.unfinished** · MUST · rows — `startRun` releases the lease `unfinished` whenever the run has a log: once the event was appended, and when the run already had one.

Example `verdicts/first-append.jsonl#a-start-of-a-run-with-no-log-appends-its-events-at`:

```json
{
  "given": {
    "lease": { "held": 1 },
    "fresh": true,
    "first": { "log": "timers", "length": 1, "events": [] }
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": ["run-timers-e1"],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

Why: the run's first executor finds it, and a start repeated a moment after another may have taken the lease before any executor claimed the run.

<a id="run.start.no-fence"></a>
**run.start.no-fence** · MUST · rows — `startRun` sends no fencing append first.

Example `verdicts/first-append.jsonl#a-start-of-a-run-with-no-log-appends-its-events-at`:

```json
{
  "given": {
    "lease": { "held": 1 },
    "fresh": true,
    "first": { "log": "timers", "length": 1, "events": [] }
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": ["run-timers-e1"],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

<a id="run.start.result"></a>
**run.start.result** · MUST · rows

| key         | when                                                                                                  | answer        |
| ----------- | ----------------------------------------------------------------------------------------------------- | ------------- |
| `started`   | `startRun` appended the event (or a retry of it was already in place)                                 | `"started"`   |
| `exists`    | `startRun` found that the run already has a log (or met `SequenceConflict`)                           | `"exists"`    |
| `deleted`   | `startRun` found the run's lease retired (the run was deleted)                                        | `"deleted"`   |
| `busy`      | `startRun` found the lease held, or the store answered `LeaseLost` (a newer lease has fenced the run) | `"busy"`      |
| `too-large` | `startRun`'s event would be over `MAX_EVENT_BYTES` as stored                                          | `"too-large"` |

Example `verdicts/first-append.jsonl#a-start-of-a-run-with-no-log-appends-its-events-at`:

```json
{
  "given": {
    "lease": { "held": 1 },
    "fresh": true,
    "first": { "log": "timers", "length": 1, "events": [] }
  },
  "answer": {
    "answer": "started",
    "append": {
      "expectedSeq": 0,
      "events": ["run-timers-e1"],
      "refused": "busy",
      "conflict": "exists"
    },
    "release": { "unfinished": "if-logged" }
  }
}
```

<a id="run.start.requested"></a>
**run.start.requested** · MUST · types

Type: [`startRequested`](../../EXPORTS.md)

<a id="run.start.requested.checks"></a>
**run.start.requested.checks** · MUST · ts

| key            | when                                                                                         | answer            | message                                                                |
| -------------- | -------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------- |
| `run-id`       | `startRequested` is given a `runId` that is no run id                                        | `invalid-request` | `run id: ...`                                                          |
| `director-ref` | `startRequested` is given a `directorRef` that is no name                                    | `invalid-request` | `directorRef: ` and the `NameRefusal`'s message                        |
| `labels-many`  | `startRequested` is given more than 16 `labels`                                              | `invalid-request` | `a run takes at most 16 labels, not <n>`                               |
| `label-name`   | `startRequested` is given a label whose name is not 1 to 64 letters, digits, `.`, `_` or `-` | `invalid-request` | `label name "<name>" must be 1 to 64 letters, digits, ".", "_" or "-"` |
| `label-value`  | `startRequested` is given a label whose value is not 1 to 256 characters                     | `invalid-request` | `label <name> must have a value of 1 to 256 characters`                |

<a id="run.start.requested.mints"></a>
**run.start.requested.mints** · MUST · ts — `startRequested` mints a run id with `node.ids` when it is absent.

<a id="run.start.requested.answers"></a>
**run.start.requested.answers** · MUST · ts — `startRequested` answers `NewRun = { ok: true; runId } | { ok: false; error }`, for what `startRun` returned:

| key         | when          | answer        | message                                       |
| ----------- | ------------- | ------------- | --------------------------------------------- |
| `exists`    | `"exists"`    | `run-exists`  | `run <id> already exists`                     |
| `deleted`   | `"deleted"`   | `run-deleted` | `run <id> was deleted: a run id is used once` |
| `busy`      | `"busy"`      | `run-busy`    | `run <id> is held by another executor`        |
| `too-large` | `"too-large"` | `too-large`   |                                               |

<a id="run.start.requested.too-large"></a>
**run.start.requested.too-large** · MUST · ts — The `too-large` message of `startRequested` says why:

| node                                                                       | message                                                                                                                                                        |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a node with no blob store                                                  | `run <id>'s run.started is over the 262144 bytes an event may be: give the node a blob store (ports.blobs) and its trigger's payload leaves the log`           |
| a node with one                                                            | `run <id>'s run.started is over the 262144 bytes an event may be, even with its payloads in the node's blob store`                                             |
| whatever the node, when the event would be over with every payload spilled | `run <id>'s run.started is over the 262144 bytes an event may be: its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures` |

## timer

<a id="timer.fires"></a>
**timer.fires** · MUST · rows — A node fires a timer by pushing `timerInput(timerId)` to the run's inbox, an `input.timer` whose `inputId` is fixed by the timer id.

Example `names/node-inputs.jsonl#a-timer-firing`:

```json
{
  "given": { "of": "timer", "timerId": "reminder" },
  "answer": {
    "kind": "input.timer",
    "data": { "inputId": "_timer-reminder", "timerId": "reminder" }
  }
}
```

<a id="timer.replaces"></a>
**timer.replaces** · MUST · rows — The duty `replaces` what was queued: the node acks the input before it pushes it, and a timer set again fires at its new time only.

Why: The inbox keeps the first of two pushes of one input id.

<a id="timer.local"></a>
**timer.local** · MUST · ts — A node of one process, the local runtime, pushes each firing once its `notBefore` has passed by its own clock and wakes itself for the next.

<a id="timer.local.clock"></a>
**timer.local.clock** · MAY · ts — A node of one process can run on a clock it is given (a day of waits passed at once in a test) beside any inbox, whose clock it need not share.

<a id="timer.never-refused"></a>
**timer.never-refused** · MUST · rows — A firing is the node's own input, queued before the run let go of its timer, so it is never refused.

Why: a firing is the node's own input, queued before the run let go of its timer.

## value

<a id="value.too-large.append"></a>
**value.too-large.append** · MUST · ts — `withSpill` measures each event of an append with `tooLarge` before it spills anything, and answers one too large `{ ok: false, error: "TooLarge", index }`, the index of the first such event, writing nothing and putting no blob.

## view

<a id="view.read.signature"></a>
**view.read.signature** · MUST · types — A node reads a run's state from its store filled ([reading.fill](#reading.fill)).

Type: [`readState`](../../EXPORTS.md)

<a id="view.read.at-head"></a>
**view.read.at-head** · MUST · ts — `readState` asks the head and returns `cached` itself when nothing was appended past it.

<a id="view.read.past-cached"></a>
**view.read.past-cached** · MUST · ts — When something was appended past it, `readState` reads only the events after `cached.head` and folds them onto it.

<a id="view.read.deleted"></a>
**view.read.deleted** · MUST · ts — A head below `cached.head` means the run was deleted, and `readState` folds from the start.

<a id="view.read.once"></a>
**view.read.once** · MUST · ts — A node that keeps the last state of each run it serves and passes it back reads each event once.

<a id="view.states.signature"></a>
**view.states.signature** · MUST · types

Type: [`runStates`](../../EXPORTS.md), [`RunStates`](../../EXPORTS.md)

<a id="view.states.state"></a>
**view.states.state** · MUST · ts — `state` is `readState` from the state kept (the one with the furthest head when reads overlap).

<a id="view.states.live"></a>
**view.states.live** · MUST · ts — `live` folds every run the store lists as live.

<a id="view.states.tree"></a>
**view.states.tree** · MUST · ts — `tree` is the run and every descendant its parent does not yet see ended.

<a id="view.states.forget"></a>
**view.states.forget** · MUST · ts — `forget` drops the state kept of a run ([erase.forget](#erase.forget)).

<a id="view.states.forget.in-flight"></a>
**view.states.forget.in-flight** · MUST · ts — A read of the run under way when it is forgotten answers its caller and keeps nothing.

Why: it may hold the content just erased.

<a id="view.states.cap"></a>
**view.states.cap** · MUST · ts — `RunStates` keeps up to `cap` runs and drops the least recently read past it.

<a id="view.states.cap.default"></a>
**view.states.cap.default** · MUST · ts — `cap` is 10 000 unless given.

<a id="view.kept.signature"></a>
**view.kept.signature** · MUST · types

Type: [`keptStates`](../../EXPORTS.md), [`KeptStates`](../../EXPORTS.md)

Why: so that what it keeps is forgotten as `RunStates`' is.

<a id="view.order.spawned.readers"></a>
**view.order.spawned.readers** · MUST · rows — `runReport`'s first child that has not ended, `treeUsage`'s rows, `childrenToLookUp` and `RunStates.tree` (each run before its children) all take the order spawned.
