# Reference: hub

Generated from the rule records. Do not edit. Protocol 0.48.0.

`@corbits-experimental/core-hub` and `@corbits-experimental/core-client`. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [client](#client)
- [hub](#hub)
- [op](#op)
- [readers](#readers)
- [wire](#wire)

## client

<a id="client.imports.protocol-alone"></a>
**client.imports.protocol-alone** · MUST · ts — `@corbits-experimental/core-client` imports `@corbits-experimental/core-protocol` alone, like the hub.

<a id="client.create.signature"></a>
**client.create.signature** · MUST · unchecked — `createHubClient({ endpoint, token, fetch?, insecure?, ca?, pin? })` returns a `HubClient` with one method per route above (the table's last column).

<a id="client.create.fetch"></a>
**client.create.fetch** · MUST · ts — `fetch` is the global one unless given.

<a id="client.create.in-process"></a>
**client.create.in-process** · MUST · ts — A hub in the same process is reached with `hub.connect(token)`, which gives `endpoint`, `token` and `fetch`.

<a id="client.refusal.hub-error"></a>
**client.refusal.hub-error** · MUST · ts — A refusal rejects with a `HubError` carrying the `status`, the `error` and the `detail`, whose message is the `detail` (`no such run <id>`).

<a id="client.refusal.failure"></a>
**client.refusal.failure** · MUST · ts — A `HubError` carries `failure`, the `Failure` a `LocalError` carries for the same mistake, read back from the status and `error` with the protocol's `failureOf` ([op.failure-of.client](protocol.md#op.failure-of.client)).

Why: The same mistake reads the same as from `@corbits-experimental/core-local`, `failure.code` included.

<a id="client.answer.no-gate"></a>
**client.answer.no-gate** · MUST · ts — `answer(undefined, ...)` is refused with `no open gate to answer`.

<a id="client.stream.ends"></a>
**client.stream.ends** · MUST · ts — `stream` is an async iterable of `Event`s that ends at the run's terminal event or on `signal`.

<a id="client.stream.reconnect"></a>
**client.stream.reconnect** · MUST · ts — `stream` carries on through a dropped connection or a hub restart: the client opens the stream again with `Last-Event-ID`.

<a id="client.stream.retry-wait"></a>
**client.stream.retry-wait** · MUST · unchecked — Before it opens the stream again the client waits 250 ms, then twice as long each time up to 4 s.

<a id="client.stream.4xx"></a>
**client.stream.4xx** · MUST · ts — `stream` throws a 4xx.

Why: No retry fixes a 4xx.

<a id="client.feed"></a>
**client.feed** · MUST · ts — `feed` yields each `RunsPage` of `GET /feed`, carrying on as `stream` does ([client.stream.reconnect](#client.stream.reconnect), [client.stream.retry-wait](#client.stream.retry-wait), [client.stream.4xx](#client.stream.4xx)), until `signal`.

<a id="client.state"></a>
**client.state** · MUST · ts — `state` resolves the run's `RunReport<ServedState>` ([op.served-state](../common/op.md#op.served-state)).

<a id="client.run.reads"></a>
**client.run.reads** · MUST · unchecked — `run(runId)` reads the report after each batch of the run's stream, a `head` frame apart, and looks again each second for what moves only in its children.

<a id="client.run.start"></a>
**client.run.start** · MUST · ts — `run(director, { ...start, signal? })`, given a director or `{ ref }` naming one, starts the run as `start` does and then waits on it as `run(runId)` does; the report carries its `runId`.

<a id="client.start.unfollowed"></a>
**client.start.unfollowed** · MAY · unchecked — `start` is for a run another caller follows, or none does.

<a id="client.run.queued"></a>
**client.run.queued** · MUST · ts — `run` right after an answer waits for the run to take it: the report the hub serves reads a run whose tree has an input waiting in the inbox as waiting on nobody ([readers.waiting-absent.queued](../common/readers.md#readers.waiting-absent.queued)).

Why: The report the hub serves reads a run whose tree has an input waiting in the inbox as waiting on nobody ([readers.waiting-absent.queued](../common/readers.md#readers.waiting-absent.queued)).

## hub

<a id="hub.imports.protocol-only"></a>
**hub.imports.protocol-only** · MUST · unchecked — The hub imports `@corbits-experimental/core-protocol` only; `apps/hub` wires the adapters.

<a id="hub.state.kept"></a>
**hub.state.kept** · MUST · unchecked — Folded states are kept by run id in the protocol's `runStates`, read with `readState` ([view.states.state](protocol.md#view.states.state), [view.read.at-head](protocol.md#view.read.at-head), [view.read.past-cached](protocol.md#view.read.past-cached)).

<a id="hub.state.cap"></a>
**hub.state.cap** · MUST · unchecked — The hub keeps the 10,000 runs it read most recently ([view.states.cap](protocol.md#view.states.cap), [view.states.cap.default](protocol.md#view.states.cap.default)).

<a id="hub.state.dropped"></a>
**hub.state.dropped** · MUST · unchecked — A run the hub has dropped is folded from the start the next time it is read, as is a run after any erase or delete of it, whatever its outcome ([erase.forget](protocol.md#erase.forget)).

<a id="hub.claim.unfit.detail"></a>
**hub.claim.unfit.detail** · MUST · ts — The `detail` of the hub's 409 `unfit` ([op.claim.unfit](../roles/node.md#op.claim.unfit)) says to upgrade the hub before its workers.

Why: A worker wired wrongly is refused at its first claim, before it holds a run; the append still enforces the rule, and the claim tells an honest worker early.

<a id="hub.claim.pages"></a>
**hub.claim.pages** · MUST · unchecked — A claim asks `inbox.waiting` and `lease.abandoned`, a page of each, the page doubling while what it could not offer fills one, until it has `max` runs or the stores have no more.

<a id="hub.claim.no-live-visit"></a>
**hub.claim.no-live-visit** · MUST · ts — A claim never visits the live runs, so it costs the same with ten live runs as with a million.

<a id="hub.listen.loop"></a>
**hub.listen.loop** · MUST · unchecked — Each hub process runs one listen loop over its inbox and lease (`Inbox.listen`, `Lease.listen`, [port.inbox.listen](../roles/inbox.md#port.inbox.listen), [port.lease.listen](../roles/lease.md#port.lease.listen)), and every held claim looks again when it wakes.

<a id="hub.listen.no-lost-change"></a>
**hub.listen.no-lost-change** · MUST · unchecked — The loop starts its next listen before it wakes the claims, and a claim subscribes before it looks, so a change between the two is never lost.

<a id="hub.listen.poll-interval"></a>
**hub.listen.poll-interval** · MUST · unchecked — A store that cannot say when it changes listens by polling (every 250 ms for the durable stores, [port.lease.listen.polling](../roles/lease.md#port.lease.listen.polling)).

<a id="hub.listen.no-tick"></a>
**hub.listen.no-tick** · MUST · unchecked — There is no recheck tick beside the loop.

<a id="hub.blobs.app-store"></a>
**hub.blobs.app-store** · MUST · unchecked — `apps/hub` picks a durable blob store by `BLOBS`, the log store's family unless told.

<a id="hub.duties.other-kinds"></a>
**hub.duties.other-kinds** · MUST · unchecked — An append that holds no `child.spawned`, `child.cancelRequested`, `message.sent`, `timer.set` or terminal event reads no state for a duty.

Why: No other kind makes a duty.

<a id="hub.duties.cause"></a>
**hub.duties.cause** · MUST · ts — Neither `{ ok: true, head, owed: true }` ([port.log.owed.node](../roles/node.md#port.log.owed.node)) nor the claim's answer carries the cause, so the hub tells it to its `onError` with the run's id.

<a id="hub.erase-runs.loop"></a>
**hub.erase-runs.loop** · MUST · ts — `eraseRuns({ labels, cancel? })` in `@corbits-experimental/core-client` lists the runs carrying `labels` not yet erased, erases each ended one, and lists again until none is left, answering `{ erased, refused }`.

<a id="hub.erase-runs.live"></a>
**hub.erase-runs.live** · MUST · ts — `eraseRuns` cancels each live one when given `cancel` (and is refused `run-live` for it otherwise) and asks to erase it until it has ended.

<a id="hub.remove-runs.ended-meanwhile"></a>
**hub.remove-runs.ended-meanwhile** · MUST · ts — `eraseRuns` and `deleteRuns` take a cancel refused `run-ended` as the run having ended, and remove it as any ended run.

Why: a run can end between the listing and its cancel: a child whose cancelled parent's end cancelled it first, or one that finished meanwhile.

<a id="hub.remove-runs.signal"></a>
**hub.remove-runs.signal** · MUST · ts — Once the query's `signal` aborts, `eraseRuns` and `deleteRuns` wait on no run to end: each they would wait on is refused with the last failure its removal was answered.

Why: an executor that holds a run and never takes its cancel keeps it live, and nothing else bounds the wait.

<a id="hub.delete-runs.loop"></a>
**hub.delete-runs.loop** · MUST · ts — `deleteRuns({ labels, cancel? })` in `@corbits-experimental/core-client` lists the runs carrying `labels`, erased whole or not, deletes each ended one with its log, and lists again until none is left, answering `{ deleted, refused }`.

Why: a run whose values stayed in its events, which `eraseRuns` is refused `values-inline`, can only be deleted.

<a id="hub.delete-runs.live"></a>
**hub.delete-runs.live** · MUST · ts — `deleteRuns` cancels each live one when given `cancel` (else is refused `run-live` for it) and asks to delete it while refused `run-live` or `run-busy`, until it has ended and is deleted, as `eraseRuns` does ([hub.erase.settles](../roles/hub.md#hub.erase.settles)).

<a id="hub.bytes.client-stream"></a>
**hub.bytes.client-stream** · MUST · ts — The client puts a stream chunked.

<a id="hub.bodies.protocol"></a>
**hub.bodies.protocol** · MUST · unchecked — Bodies are checked with the protocol's parsers and node procedures, never with the schema library itself:

| body                       | checked with                                                    |
| -------------------------- | --------------------------------------------------------------- |
| a start, a cancel, a claim | `parse` with `StartRequest`, `CancelRequest` and `ClaimRequest` |
| an input                   | `pushInput` with `acceptInput`, `cancelInput` or `answerInput`  |
| a run id                   | `findRun`                                                       |
| the ports                  | the request schemas and `parseAppendRequest`                    |

<a id="hub.refusal.words"></a>
**hub.refusal.words** · MUST · ts — A procedure's refusal answers as the protocol's `problemOf` says, its `detail` what to fix in the words `@corbits-experimental/core-local` throws for the same mistake.

<a id="hub.auth.tokens.checked"></a>
**hub.auth.tokens.checked** · MUST · ts — Rows are checked when the hub is created: a missing or malformed field, two rows with one secret, or two executors with one id stops it.

<a id="hub.auth.tokens.error"></a>
**hub.auth.tokens.error** · MUST · ts — The error that stops a hub being created names the row and what to change, never the secret.

<a id="hub.auth.pools.name.tokens"></a>
**hub.auth.pools.name.tokens** · MUST · ts — A pool that is no name refuses the credential, from `tokens` when the hub is made.

<a id="hub.auth.pools.name.authenticate"></a>
**hub.auth.pools.name.authenticate** · MUST · ts — A pool that is no name refuses the credential, from `authenticate` when it answers.

<a id="hub.auth.door.facts"></a>
**hub.auth.door.facts** · MUST · ts — The hub gathers the door's facts in one place: the run's `run.started` and head from its log, and the live lease from `lease.holder`.

<a id="hub.auth.door.cases"></a>
**hub.auth.door.cases** · MUST · ts — The door's cases are `conformance/hub/executor-access.jsonl`, its `during` rows those of a call that waits.

<a id="hub.auth.refusal.detail"></a>
**hub.auth.refusal.detail** · MUST · ts — A refusal's `detail` says what to change (`events[0] (child.spawned) starts coder, which executor desk may not spawn: give its credential spawns that cover coder`).

<a id="hub.auth.authenticate.presented"></a>
**hub.auth.authenticate.presented** · MUST · ts — `authenticate` is given what the caller presented, whatever transport carried it: `{ token? }`, and on the operator API the HTTP `request` too.

Why: It is the one place an application in front of the hub, which already knows its users from its own sessions, identifies the caller.

<a id="hub.auth.authenticate.broken"></a>
**hub.auth.authenticate.broken** · MUST · ts — An executor `authenticate` answers that breaks the rules of a configured credential is a 500, told to `onError`.

<a id="hub.auth.authenticate.refused.reason"></a>
**hub.auth.authenticate.refused.reason** · MUST · ts — `authenticate` answering `{ refused: string }` is a 401 whose `detail` is that reason (`the session expired`).

<a id="hub.auth.authenticate.reason-message"></a>
**hub.auth.authenticate.reason-message** · MUST · ts — The client's `HubError` carries the reason of a 401 as its message.

<a id="hub.shape.create"></a>
**hub.shape.create** · MUST · unchecked — `packages/hub` exports `createHub(options: HubOptions): Hub`.

<a id="hub.shape.options"></a>
**hub.shape.options** · MUST · unchecked — `HubOptions = { ports: HubPorts; tokens?: HubTokens; authenticate?: Authenticate; transports?: ServerTransport[]; clock?; ids?; integrity?: IntegrityScheme; spill?: SpillOptions; maxBlobBytes?: number; onError?: (error: unknown, runId?: RunId) => void }`.

<a id="hub.shape.options.credentials"></a>
**hub.shape.options.credentials** · MUST · ts — `HubOptions` is given with `tokens`, `authenticate` or both.

<a id="hub.shape.ports"></a>
**hub.shape.ports** · MUST · unchecked — `HubPorts = Pick<Ports, "logStore" | "lease" | "inbox"> & Partial<Pick<Ports, "blobs">>`.

<a id="hub.shape.ports.blobs"></a>
**hub.shape.ports.blobs** · MUST · rows — With no `blobs`, the hub has one in memory; `spill` is its threshold ([blob.spill.threshold](../roles/node.md#blob.spill.threshold)); `maxBlobBytes` the most content one put takes, 64 MiB unless given ([port.blobs.max](../roles/node.md#port.blobs.max)).

<a id="hub.shape.tokens"></a>
**hub.shape.tokens** · MUST · rows — `HubTokens = { operator?: OperatorToken[]; executor?: ExecutorToken[] }`, `Secret = { token: string } | { sha256: string | [string, string] }`, `OperatorToken = Caller & Secret`, `ExecutorToken = ExecutorCredential & Secret`.

<a id="hub.shape.authenticate"></a>
**hub.shape.authenticate** · MUST · unchecked — `Authenticate = (presented: Presented) => Caller | ExecutorCaller | Refused | undefined | Promise<...>`, `Caller = { id: string; scope?: Labels; erase?: true }`, `ExecutorCaller = ExecutorCredential & { role: "executor" }` and `Refused = { refused: string }`.

<a id="hub.shape.clock"></a>
**hub.shape.clock** · MUST · rows — The clock stamps `run.started` and times the hold on an offered run and the refs claims named.

<a id="hub.shape.ids"></a>
**hub.shape.ids** · MUST · ts — `ids` mints run, event and input ids.

<a id="hub.shape.integrity"></a>
**hub.shape.integrity** · MUST · ts — With `integrity` the hub puts its log store behind `withIntegrity`, the node's door, which links and, when the scheme signs, proves every event the hub appends: a worker's, sent bare, its `run.started` and the children it starts.

<a id="hub.shape.integrity.none"></a>
**hub.shape.integrity.none** · MUST · rows — Without `integrity` the hub seals nothing; an executor's append that carries `prev` or `proof` is still refused ([integrity.seals.executor-refused](../roles/hub.md#integrity.seals.executor-refused)).

<a id="hub.shape.on-error"></a>
**hub.shape.on-error** · MUST · ts — Where the answer does not carry the cause (a 500, an append answered `owed`, a run a claim could not offer), the hub tells it to `onError`.

Why: A hub only answers requests, so each of its failures is an answer.

<a id="hub.shape.on-error.default"></a>
**hub.shape.on-error.default** · MUST · ts — `onError` is by default a line on stderr (`hub: run <id>: <message>`).

<a id="hub.shape.hub"></a>
**hub.shape.hub** · MUST · unchecked — `Hub` is `{ fetch(input: Request | string, init?: RequestInit): Promise<Response>; handle: Handle; connect(token: string): { endpoint; token; fetch } } & AsyncDisposable`, its `fetch` shaped like the global one.

<a id="hub.shape.transports"></a>
**hub.shape.transports** · MUST · ts — `handle` is the node's one entry for a call of the binding ([wire.transport.hub](protocol.md#wire.transport.hub)), which `fetch` hands every HTTP call and each of `transports`, served when the hub is made, every call it receives.

<a id="hub.shape.connect"></a>
**hub.shape.connect** · MUST · ts — `connect` gives what a client, a worker or remote ports in the same process take to reach the hub as `token`'s holder, its `fetch` the hub's, so its `endpoint`, `http://localhost`, names no socket.

<a id="hub.shape.dispose"></a>
**hub.shape.dispose** · MUST · ts — Disposing the hub ends the event streams and long polls it holds open and stops its transports.

Why: so the server in front of it can stop.

<a id="hub.shape.ws"></a>
**hub.shape.ws** · MUST · ts — `createServerTransportWebSocket({ port?, hostname?, tls?, maxUnreadBytes? })` is the WebSocket transport's node half: given to `transports`, it serves the binding on a socket of its own, and its `endpoint` names it once served.

<a id="hub.shape.ws.defaults"></a>
**hub.shape.ws.defaults** · MUST · ts — The WebSocket transport's socket is `localhost` and a port the system picks unless given; `wss:` with `tls: { cert, key }`.

<a id="hub.shape.ws.unread"></a>
**hub.shape.ws.unread** · MUST · ts — `maxUnreadBytes` bounds the bytes of puts one connection holds that the store has not read, past which the transport closes the connection ([wire.ws.closes](../roles/node.md#wire.ws.closes)).

<a id="hub.shape.ws.unread.default"></a>
**hub.shape.ws.unread.default** · MUST · unchecked — `maxUnreadBytes` is `MAX_BLOB_BYTES` unless given, and a hub given a larger `maxBlobBytes` gives its transport as much.

<a id="hub.workers.refused"></a>
**hub.workers.refused** · MUST · ts — The hub refusing a worker stops it: the worker stops claiming and its `stopped` rejects with an error that names the hub, the status and what to fix.

Why: no retry fixes a refused token, a wrong path or a claim the hub calls `unfit` ([op.work.refused](../roles/executor.md#op.work.refused)).

<a id="hub.workers.stopped"></a>
**hub.workers.stopped** · MUST · unchecked — A process that awaits `stopped`, as `apps/worker` does, ends on it; one that does not leaves it to the runtime as an unhandled rejection.

<a id="hub.workers.on-error"></a>
**hub.workers.on-error** · MUST · ts — Everything else a worker carries on from and tells its `onError`, by default a line on stderr.

<a id="hub.workers.retried"></a>
**hub.workers.retried** · MUST · ts — A claim the hub could not answer and a run whose cycle threw are both tried again after `backoffMs`.

<a id="hub.problem.default-words"></a>
**hub.problem.default-words** · MUST · ts — The reference hub words each problem's `detail` as its own default English sentence (`no such run <id>`, `run <id> has ended`, the parser's message for a bad body); a conformance row matches a problem by its status and code and never compares these words.

## op

<a id="op.operator.client-security.http"></a>
**op.operator.client-security.http** · MUST · ts — Over HTTP, answers . The client: `createHubClient({ endpoint, insecure?, ca?, pin? })`.

## readers

<a id="readers.settled.run-stops.http"></a>
**readers.settled.run-stops.http** · MUST · ts — Over HTTP, `GET /runs/:id`, its stream answers . The client: `run(runId, { signal? })`.

## wire

<a id="wire.endpoint.judged.http"></a>
**wire.endpoint.judged.http** · MUST · ts — Over HTTP, answers . The client: `createHubClient(..)` throws.
