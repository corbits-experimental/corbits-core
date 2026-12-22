# Role: blobs

Generated from the rule records. Do not edit. Protocol 0.48.0.

A blob store keeps a run's values too large for its log, named by their hash.

## Contents

- [adapter](#adapter)
- [port](#port)
- [blob](#blob)
- [every adapter](#every-adapter)

## adapter

<a id="adapter.blobs.delete.only-removal"></a>
**adapter.blobs.delete.only-removal** · MUST · unobservable — `delete` and `close` remove a run's blobs ([port.blobs.delete.all](#port.blobs.delete.all), [port.blobs.close](#port.blobs.close)), and are the only removals.

## port

<a id="port.blobs.raw"></a>
**port.blobs.raw** · MUST · rows — Blob operations are raw, one blob per call, outside every codec.

<a id="port.blobs.put.streams"></a>
**port.blobs.put.streams** · MUST · rows — The store salts, hashes and counts the bytes as they stream, and answers the name and the size counted.

<a id="port.blobs.put.ended"></a>
**port.blobs.put.ended** · MUST · rows — The store keeps nothing unless the bytes ended, and ended at `size` when it was stated (`BlobSizeError`).

<a id="port.blobs.put.errored"></a>
**port.blobs.put.errored** · MUST · rows — A stream that errors, a connection cut before the transport's own end of the body, keeps nothing.

<a id="port.blobs.put.twice"></a>
**port.blobs.put.twice** · MUST · rows — The same content put twice is two blobs under two names.

<a id="port.blobs.get.absent"></a>
**port.blobs.get.absent** · MUST · rows — `get` answers `undefined` for a blob the run does not hold.

<a id="port.blobs.get.size-first"></a>
**port.blobs.get.size-first** · MUST · rows — For a blob the run holds, `get` answers the content's whole `size`, then the bytes asked for: all of them, or the `range`.

<a id="port.blobs.get.range"></a>
**port.blobs.get.range** · MUST · rows — The `range` is clamped to the content (an offset past the end reads nothing; `servedRange`).

Example `blobs/ranges.jsonl#servedrange-of-no-range-is-the-whole-content`:

```json
{ "given": { "size": 10 }, "answer": { "offset": 0, "length": 10 } }
```

<a id="port.blobs.get.by-range"></a>
**port.blobs.get.by-range** · MUST · rows — A reader with little room reads a large blob a range at a time and holds no more than one.

<a id="port.blobs.get.stored"></a>
**port.blobs.get.stored** · MUST · rows — `stored` asks for the stored form, salt first, for a reader that checks it hashes to the name.

<a id="port.blobs.stat"></a>
**port.blobs.stat** · MUST · rows — `stat` answers the content size of each blob named, in the order asked, `undefined` for one not held.

<a id="port.blobs.bytes-exact"></a>
**port.blobs.bytes-exact** · MUST · rows — Any of the 256 byte values and an empty blob round-trip.

<a id="port.blobs.delete.ids"></a>
**port.blobs.delete.ids** · MUST · rows — `delete` removes the blobs `ids` names of the run.

<a id="port.blobs.delete.except"></a>
**port.blobs.delete.except** · MUST · rows — `delete` removes every blob of the run but those `except` names.

<a id="port.blobs.delete.all"></a>
**port.blobs.delete.all** · MUST · rows — `delete` removes every blob of the run, and no other's, when neither `ids` nor `except` is given, and is idempotent.

<a id="port.blobs.delete.closed"></a>
**port.blobs.delete.closed** · MUST · rows — The request is closed: a store refuses a shape it does not know, a field it does not know or `ids` and `except` both, by rejecting with `DeleteShapeError`, whose `failure` is `invalid-request`, having deleted nothing.

Why: A store that does not know `except` refuses it rather than delete the whole run's content ([erase.unnamed.no-except](log-store.md#erase.unnamed.no-except)).

<a id="port.blobs.delete.streaming-put"></a>
**port.blobs.delete.streaming-put** · MUST · rows — A put still streaming is no blob until its bytes end: no delete with `ids` or `except` touches it, and it commits as it would have.

<a id="port.blobs.close"></a>
**port.blobs.close** · MUST · rows — `close({ runId })` deletes every blob of the run, and no other's, and closes the run; a repeat is no error and deletes what a put whose writer died part way left.

Why: A node calls it when it erases a run whole or deletes it ([erase.close-first](node.md#erase.close-first), [erase.delete-run.order](node.md#erase.delete-run.order)); a store that cannot refuse a put atomically against another key keeps a dead writer's bytes until the close is repeated.

<a id="port.blobs.close.put"></a>
**port.blobs.close.put** · MUST · rows — A put for a run the store closed rejects `run-closed` (in TypeScript `RunClosedError`) and keeps nothing, whether it began after the close or was streaming when the close answered and ends after it.

<a id="port.blobs.close.sticky"></a>
**port.blobs.close.sticky** · MUST · rows — A closed run stays closed for the store's life: every handle on the same backing refuses its puts, after the store is opened again too.

## blob

<a id="blob.entry.refused"></a>
**blob.entry.refused** · MUST · rows

| key           | when                                                                                        | answer | message                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------- |
| `no-position` | an append of an event whose `blobs` names a path that is not a payload position of its kind |        |                                                                                           |
| `twice`       | an append of an event whose `blobs` names one path twice                                    |        |                                                                                           |
| `not-empty`   | an append of an event that holds anything but the empty value at a path its `blobs` names   |        | `data.<path> must be empty, its value in the blob blobs names: append an event as stored` |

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
