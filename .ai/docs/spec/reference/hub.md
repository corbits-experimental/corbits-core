# Reference: hub

Generated from the rule records. Do not edit. Protocol 0.47.0.

`@corbits-experimental/core-hub` and `@corbits-experimental/core-client`. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [client](#client)
- [hub](#hub)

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
**client.refusal.failure** · MUST · ts — A `HubError` carries `failure`, the `Failure` a `LocalError` carries for the same mistake, read back from the status and `error` with the protocol's `failureOf` ([op.failure-of.client](../roles/client.md#op.failure-of.client)).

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

<a id="hub.claim.unfit.detail"></a>
**hub.claim.unfit.detail** · MUST · ts — The `detail` of the hub's 409 `unfit` ([op.claim.unfit](../roles/node.md#op.claim.unfit)) says to upgrade the hub before its workers.

Why: A worker wired wrongly is refused at its first claim, before it holds a run; the append still enforces the rule, and the claim tells an honest worker early.

<a id="hub.listen.poll-interval"></a>
**hub.listen.poll-interval** · MUST · unchecked — A store that cannot say when it changes listens by polling (every 250 ms for the durable stores, [port.lease.listen.polling](../roles/lease.md#port.lease.listen.polling)).

<a id="hub.blobs.app-store"></a>
**hub.blobs.app-store** · MUST · unchecked — `apps/hub` picks a durable blob store by `BLOBS`, the log store's family unless told.

<a id="hub.auth.refusal.detail"></a>
**hub.auth.refusal.detail** · MUST · ts — A refusal's `detail` says what to change (`events[0] (child.spawned) starts coder, which executor desk may not spawn: give its credential spawns that cover coder`).

<a id="hub.shape.on-error.default"></a>
**hub.shape.on-error.default** · MUST · ts — `onError` is by default a line on stderr (`hub: run <id>: <message>`).

<a id="hub.problem.default-words"></a>
**hub.problem.default-words** · MUST · ts — The reference hub words each problem's `detail` as its own default English sentence (`no such run <id>`, `run <id> has ended`, the parser's message for a bad body); a conformance row matches a problem by its status and code and never compares these words.
