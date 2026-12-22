# Role: lease

Generated from the rule records. Do not edit. Protocol 0.48.0.

A lease store hands out the exclusive, fenced right to append to a run, as an increasing number.

## Contents

- [port](#port)
- [every adapter](#every-adapter)

## port

<a id="port.lease.abandoned"></a>
**port.lease.abandoned** · MUST · rows — A run's lease is abandoned when its holder left work for the next one: released `unfinished`, or run out without a release (its holder gone).

<a id="port.lease.abandoned.lists"></a>
**port.lease.abandoned.lists** · MUST · rows — `abandoned` lists the runs whose lease is abandoned, the one abandoned longest first, at most `limit`.

Why: A node that finds work this way asks the lease, not every run.

<a id="port.lease.abandoned.run-id"></a>
**port.lease.abandoned.run-id** · MUST · rows — With `runId` `abandoned` lists that run alone.

<a id="port.lease.abandoned.until-acquire"></a>
**port.lease.abandoned.until-acquire** · MUST · rows — A run stays listed until the next `acquire`.

<a id="port.lease.abandoned.row"></a>
**port.lease.abandoned.row** · MUST · rows — Each row names the lease last handed out for the run and `waitedMs`, how long ago it ran out or was released unfinished, counted on the store's own clock.

Why: so nodes whose clocks differ read the same wait.

<a id="port.lease.release.clean"></a>
**port.lease.release.clean** · MUST · rows — A clean release (`unfinished` absent or false) leaves nothing listed.

<a id="port.lease.release.holder-only"></a>
**port.lease.release.holder-only** · MUST · rows — Only the holder's release counts: one with a lease that is not the current holder's changes nothing.

<a id="port.lease.release.idempotent"></a>
**port.lease.release.idempotent** · MUST · rows — Release is idempotent.

<a id="port.lease.release.stale"></a>
**port.lease.release.stale** · MUST · rows — `release` answers `{ ok: true }` when its lease is the last the store handed out for the run, and `{ ok: false, error: "LeaseLost" }`, changing nothing, when a later one was handed out: a stale release with `retire` retires nothing.

Why: a deleter whose lease ran out and was taken over learns that its retire did not happen before it removes anything ([erase.delete-run.stale-retire](node.md#erase.delete-run.stale-retire)).

<a id="port.lease.retire"></a>
**port.lease.retire** · MUST · rows — A release with `retire` retires the lease: every later `acquire` of the run answers `{ ok: false, retired: true }`.

Why: the run is being deleted ([erase.delete-run.retires](node.md#erase.delete-run.retires)).

<a id="port.lease.retire.never-abandoned"></a>
**port.lease.retire.never-abandoned** · MUST · rows — A retired lease is never listed as abandoned.

<a id="port.lease.retire.holder-only"></a>
**port.lease.retire.holder-only** · MUST · rows — Only the holder's release retires.

<a id="port.lease.retire.for-life"></a>
**port.lease.retire.for-life** · MUST · rows — A retired lease stays retired for the store's life.

Why: it is how a node knows a run id was used, so a store keeps a row per run it ever leased, and an operator who wipes or replaces it frees every deleted id.

<a id="port.lease.listen"></a>
**port.lease.listen** · MUST · rows — `listen(signal)` resolves after a run is abandoned at or after the call: released `unfinished`, or its lease run out.

<a id="port.lease.listen.spurious"></a>
**port.lease.listen.spurious** · MAY · unchecked — `listen` may resolve when nothing changed, so its caller looks again and lists `abandoned`, which stays the truth.

<a id="port.lease.listen.polling"></a>
**port.lease.listen.polling** · MAY · unchecked — A store that cannot tell when it changes listens by polling (`listenByPolling(everyMs)` from the adapter kit); the memory lease wakes on the change itself.

<a id="port.lease.integer"></a>
**port.lease.integer** · MUST · rows — A lease is an integer of at least 1, called `lease` wherever it appears: the envelope's actor, an append, and the lease's results and requests.

Example `parse/refused.jsonl#an-actor-whose-lease-is-0`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 0 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="port.lease.increase"></a>
**port.lease.increase** · MUST · rows — A run's leases strictly increase, the first 1.

Why: so a store fences by comparing integers.

<a id="port.lease.exclusion"></a>
**port.lease.exclusion** · MUST · rows — A held lease excludes every other executor.

<a id="port.lease.expiry"></a>
**port.lease.expiry** · MUST · rows — An expired lease hands over with a greater lease.

<a id="port.lease.renew.expired"></a>
**port.lease.renew.expired** · MUST · rows — Renew after expiry fails, `{ ok: false; error: "LeaseLost" }`.

<a id="port.lease.holder"></a>
**port.lease.holder** · MUST · rows — `holder` answers the live lease of a run, `{ executorId, lease, expiresAt }`, or undefined when none is live: never held, released, retired or run out.

Why: It is how a node checks that a write comes from the holder.

<a id="port.lease.holder.takeover"></a>
**port.lease.holder.takeover** · MUST · rows — `holder` follows the lease to whoever took it over.

<a id="port.lease.per-run"></a>
**port.lease.per-run** · MUST · rows — Leases are per run: a run's held lease excludes no executor from another run's.

<a id="port.lease.renew"></a>
**port.lease.renew** · MUST · rows — A renew by the holder of the live lease extends it, answering `{ ok: true, expiresAt }`.

<a id="port.lease.renew.superseded"></a>
**port.lease.renew.superseded** · MUST · rows — A renew with a lease a later `acquire` superseded answers `{ ok: false, error: "LeaseLost" }`.

## every adapter

[adapter.no-opinion](adapter.md#adapter.no-opinion) · MUST · unobservable — An adapter has no opinion about runs, directors or other adapters.

[adapter.convention.secret](adapter.md#adapter.convention.secret) · MUST · rows — A key, token or password an adapter is constructed with never appears in a result, a Failure message or an event.

[failure.codes.owners](adapter.md#failure.codes.owners) · MUST · unobservable — An adapter never produces these codes otherwise:

[failure.codes.adapter](adapter.md#failure.codes.adapter) · MUST · rows — An adapter uses the other codes for the cases the table names.

[failure.codes.adapter-own](adapter.md#failure.codes.adapter-own) · MAY · unchecked — An adapter may add its own codes; [adapter.factories](../reference/adapters.md#adapter.factories) lists those this repository's adapters add.

[port.ops.data-only](adapter.md#port.ops.data-only) · MUST · unobservable — Operations never receive ports, a callback into the executor, or the log: data in, data out.

[port.factory.composes](adapter.md#port.factory.composes) · MAY · unchecked — A factory that builds an adapter may compose other ports (a secrets adapter built on a `Crypto`).

[port.failure.returned](adapter.md#port.failure.returned) · MUST · rows — A port never throws for a domain failure; it returns `Failure`.

[port.failure.programming](adapter.md#port.failure.programming) · MAY · unchecked — A port may throw for a programming error.

[port.signal.none](adapter.md#port.signal.none) · MUST · unobservable — On the log store, lease, inbox and blobs a call without an `AbortSignal` is never aborted.

[port.abort.driven](adapter.md#port.abort.driven) · MUST · rows — A driven op whose signal is aborted returns `{ ok: false, error: { code: "aborted", message } }` and never throws, an already aborted one included, so a driven op begins with `if (signal.aborted) return aborted();`.

[port.requests.schemas](adapter.md#port.requests.schemas) · MUST · rows

[port.requests.counts](adapter.md#port.requests.counts) · MUST · rows — In the request types every count is a non-negative integer, and `ttlMs`, `max`, `fromSeq` and a `listRuns` `limit` are at least 1.

[port.ops.context](adapter.md#port.ops.context) · MUST · rows — `PortContext = { runId: RunId; intentId: IntentId; key?: string; directorRef: Name; principal?: string; labels?: Labels; parentRunId?: RunId; bytes: BytesReader }` names the call's run and intent, the run's director and, where the run says, who started it, its labels and its parent.

[port.ops.context.no-sigs](adapter.md#port.ops.context.no-sigs) · MUST · rows — A `PortContext` never names the run's `sigs`.

[port.ops.context.key.not-input](adapter.md#port.ops.context.key.not-input) · MUST · rows — A module op's idempotency `key` ([port.module.key](executor.md#port.module.key)) is never part of the input.

[port.ops.context.key.may](adapter.md#port.ops.context.key.may) · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

[port.ops.four-shapes](adapter.md#port.ops.four-shapes) · MUST · rows — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

[port.ops.issued-same](adapter.md#port.ops.issued-same) · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

[port.ops.recorded-same](adapter.md#port.ops.recorded-same) · MUST · rows — Output and recorded output are the same for every op but `secrets.seal`.

[port.ops.table](adapter.md#port.ops.table) · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../reference/protocol.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

[port.ops.hydrate.same](adapter.md#port.ops.hydrate.same) · MUST · rows — The same log always hydrates to the same input.

[port.ops.hydrate.inference](adapter.md#port.ops.hydrate.inference) · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

[port.ops.hydrate.idempotent](adapter.md#port.ops.hydrate.idempotent) · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

[port.ops.hydrate.any-state](adapter.md#port.ops.hydrate.any-state) · MUST · rows — Any state of the run from its intent on hydrates an idempotent op alike.

[port.ops.hydrate.added](adapter.md#port.ops.hydrate.added) · MUST · unobservable — An op added as idempotent reads nothing a later event changes, and the protocol's tests fail for one that hydrates differently from a later state.

[port.ops.redact](adapter.md#port.ops.redact) · MUST · rows — `redactOutcome(port, op, output)` strips `envelope` from a seal output before append.

[port.ops.transient-of](adapter.md#port.ops.transient-of) · MUST · rows — `transientOf(port, op, output)` returns `Partial<{ envelopes: [hash, envelope][] }>`, the pair to remember from a seal output and nothing for any other op.

[port.shape.turn](adapter.md#port.shape.turn) · MUST · rows — `Turn` is one turn of a conversation:

[port.shape.block](adapter.md#port.shape.block) · MUST · rows — `ContentBlock` is one block of a turn, told apart by `type`:

[port.shape.block.signature](adapter.md#port.shape.block.signature) · MUST · rows — A `signature?` is an opaque provider signature, echoed back verbatim on later turns and never read by the protocol.

[port.shape.media-source](adapter.md#port.shape.media-source) · MUST · rows — `MediaSource` is where a media block's content is, told apart by `kind`; `mediaType` is a media type such as `image/png`:

[port.shape.media.read](adapter.md#port.shape.media.read) · MUST · rows — An inference adapter reads a `blob` source's bytes through `ctx.bytes` when it builds the provider's request (`mediaData`).

[port.shape.result-content.json](adapter.md#port.shape.result-content.json) · MUST · rows — An object `ResultContent` ([gate.result-content](../common/gate.md#gate.result-content)) the model reads as JSON text.

[port.shape.tool-call](adapter.md#port.shape.tool-call) · MUST · rows — A `ToolCall` is a call of tool `name`, `id` naming it in its result.

[port.shape.tool-definition](adapter.md#port.shape.tool-definition) · MUST · rows — A `ToolDefinition` is a tool as the model sees it; `inputSchema` is a JSON Schema of its `arguments`.

[port.shape.inference-options](adapter.md#port.shape.inference-options) · MUST · rows — `InferenceOptions` is per request; no other field is accepted:

[port.shape.inbound](adapter.md#port.shape.inbound) · MUST · rows — `InboundMessage` is a message that arrived (`input.message`, [input.message.no-kinds](../common/input.md#input.message.no-kinds), [input.principal](node.md#input.principal)):

[port.shape.message-id](adapter.md#port.shape.message-id) · MUST · rows — A message id (`messageId`, `inReplyTo`, `references`) is bare: no `<`, `>` or white space.

[port.shape.outbound](adapter.md#port.shape.outbound) · MUST · rows — `OutboundMessage` is a message to send (`messaging.send`):

[port.shape.attachment](adapter.md#port.shape.attachment) · MUST · rows — `Attachment` is a file in a message: a `BlobDescriptor` with its file name, `{ name: string; blob: BlobName; mediaType: MediaType; size }`.

[port.shape.send-receipt](adapter.md#port.shape.send-receipt) · MUST · rows — `SendReceipt` `{ messageId: message id; status: "delivered" | "queued" }` is what `messaging.send` answers.

[port.module.idempotent](adapter.md#port.module.idempotent) · MUST · rows — An idempotent op answers a second call with the same `key` as it answered the first.

[port.module.key.provider](adapter.md#port.module.key.provider) · MUST · unobservable — A provider's idempotency key is `key`.

[port.module.aborted](adapter.md#port.module.aborted) · MUST · rows — A module adapter's op answers an aborted signal with the `aborted` Failure.

[port.module.output](adapter.md#port.module.output) · MUST · rows — A module adapter's output must fit the op's output shape.

[port.cancel.before](adapter.md#port.cancel.before) · MUST · rows — A call to the log store, lease, inbox, blobs or crypto that its caller cancelled before the port took it is refused `aborted` and changes nothing.

[port.cancel.held](adapter.md#port.cancel.held) · MUST · rows — A held call (a `pull` waiting with `waitMs`, a `listen`) cancelled while it waits is refused `aborted`.

[port.shared.one-store](adapter.md#port.shared.one-store) · MUST · rows — Every handle on one backing of a log store, lease, inbox or blob store is one store: a handle opened before or after a write reads it, and every rule of the port holds across handles.

[sidecar.id.minted](adapter.md#sidecar.id.minted) · MUST · rows — The adapter mints the `SidecarId`.

[sidecar.adapter.ignores](adapter.md#sidecar.adapter.ignores) · MUST · rows — The adapter reads every line of the sidecar's stdout and ignores any that is not one of the messages of [sidecar.wire](../common/sidecar.md#sidecar.wire).

[sidecar.adapter.start](adapter.md#sidecar.adapter.start) · MUST · rows — The adapter answers `isolation.start` once `hello` arrives (`start-failed` if it does not within the adapter's own timeout).

[sidecar.adapter.deliver](adapter.md#sidecar.adapter.deliver) · MUST · rows — The adapter answers each `isolation.deliver` with the `delivered` or `refused` reply carrying the envelope's hash (a refusal is a `Failure`).

[sidecar.adapter.call](adapter.md#sidecar.adapter.call) · MUST · rows — The adapter sends each `isolation.call` as a `call` under an `id` distinct among the calls it has pending on that sidecar and answers it with the `result` carrying that `id`.

[sidecar.adapter.lost](adapter.md#sidecar.adapter.lost) · MUST · rows — Once the sidecar has died (exited or closed its stdin without being stopped), the adapter answers every delivery and call, pending or new, with `sidecar-lost`.

[sidecar.adapter.stop](adapter.md#sidecar.adapter.stop) · MUST · rows — On `isolation.stop` the adapter sends `stop` and ends the process itself if it has not exited after a grace period.

[blob.bytes.port-read](adapter.md#blob.bytes.port-read) · MUST · rows — A port reads bytes through its context, `ctx.bytes`.

[blob.bytes.absent](adapter.md#blob.bytes.absent) · MUST · rows — Bytes erased or never put fail the read `BytesAbsent`, and the call with code `absent`.

[input.id.encode-colon](adapter.md#input.id.encode-colon) · MUST · rows — Whoever keys a kernel input by an id from outside, such as a message's own id, encodes any colon in it (the HTTP and mail messaging adapters percent-encode `%` and `:`).

[integrity.door.adapters](adapter.md#integrity.door.adapters) · MUST · unobservable — The adapters themselves enforce nothing of the door's rules: the door in front of any of them does.

[log.append.no-secrets.adapters](adapter.md#log.append.no-secrets.adapters) · MUST · rows — Adapters that receive secret material never return it to the executor, so it cannot reach the log.
