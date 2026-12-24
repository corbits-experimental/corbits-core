# Role: log-store

Generated from the rule records. Do not edit. Protocol 0.49.0.

A log store keeps each run's log: it appends, fences, reads and lists, and never updates or deletes one event.

## Contents

- [Procedures](#procedures)
  - [port.log.append](#port.log.append)
- [port](#port)
- [blob](#blob)
- [integrity](#integrity)
- [log](#log)
- [every adapter](#every-adapter)

## Procedures

| procedure                           | what it does                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| [port.log.append](#port.log.append) | `append` checks the request, answers by the verdict, and writes all of the batch or none. |

### port.log.append

<a id="port.log.append"></a>
**port.log.append** · MUST · rows — `append` checks the request, answers by the verdict, and writes all of the batch or none.

1. Check the request; refuse a malformed append and write none of it.

   <a id="log.append.well-formed"></a>
   **log.append.well-formed** · MUST · rows

   | key               | when                                                                               | answer                                                                    |
   | ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
   | `not-new-event`   | an append `parseAppendRequest` refuses for an event that is not a `NewEvent`       | the call rejects with an `Error`, and the store writes none of the append |
   | `other-run`       | an append `parseAppendRequest` refuses for an event that names another run         | the call rejects with an `Error`, and the store writes none of the append |
   | `not-stored`      | an append `parseAppendRequest` refuses for an event that is not in its stored form | the call rejects with an `Error`, and the store writes none of the append |
   | `over`            | an append `parseAppendRequest` refuses for an event that is over `MAX_EVENT_BYTES` | the call rejects with an `Error`, and the store writes none of the append |
   | `no-expected-seq` | an append `parseAppendRequest` refuses for events without `expectedSeq`            | the call rejects with an `Error`, and the store writes none of the append |

   <a id="log.append.expected-seq"></a>
   **log.append.expected-seq** · MUST · rows — An append with events names `expectedSeq`, the current head.

   Example `log/append-verdict.jsonl#a-wrong-head`:

   ```json
   {
     "given": {
       "head": 5,
       "current": 2,
       "request": {
         "runId": "run-a",
         "lease": 2,
         "expectedSeq": 4,
         "events": [
           {
             "v": 1,
             "runId": "run-a",
             "id": "x",
             "at": "2026-11-24T10:00:00.000Z",
             "actor": { "executorId": "executor-a", "lease": 2 },
             "kind": "checkpoint",
             "data": { "message": "x" }
           }
         ]
       }
     },
     "answer": { "refused": { "code": "SequenceConflict" } }
   }
   ```

   | if                                                             | answer                                                            |
   | -------------------------------------------------------------- | ----------------------------------------------------------------- |
   | a [log.append.well-formed](#log.append.well-formed) case holds | the call rejects with an `Error`, and the store writes none of it |

2. The first case that applies answers.

   <a id="log.append.answers"></a>
   **log.append.answers** · MUST · rows — The first case that applies answers.

   | #   | key                 | when                                                                               | answer               | example                                               |
   | --- | ------------------- | ---------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------- |
   | 1   | `retry`             | an append that is a retry already in place, even after a newer lease fenced        | `{ ok: true, head }` | `log/append-verdict.jsonl#a-retry-in-place`           |
   | 2   | `lease-lost`        | an append whose lease is lower than the current lease for that run                 | `LeaseLost`          | `log/append-verdict.jsonl#a-lower-lease`              |
   | 3   | `fencing`           | an append with no events, the fencing append                                       | `{ ok: true, head }` | `log/append-verdict.jsonl#a-fencing-append`           |
   | 4   | `sequence-conflict` | an append whose `expectedSeq` is not the head                                      | `SequenceConflict`   | `log/append-verdict.jsonl#a-wrong-head`               |
   | 5   | `duplicate`         | an append of an event id the log holds at another position, any other duplicate id | `DuplicateEvent`     | `log/append-verdict.jsonl#a-retry-at-other-positions` |

   Example `log/append-verdict.jsonl#a-lower-lease`:

   ```json
   {
     "given": {
       "head": 5,
       "current": 2,
       "request": {
         "runId": "run-a",
         "lease": 1,
         "expectedSeq": 5,
         "events": [
           {
             "v": 1,
             "runId": "run-a",
             "id": "x",
             "at": "2026-11-24T10:00:00.000Z",
             "actor": { "executorId": "executor-a", "lease": 1 },
             "kind": "checkpoint",
             "data": { "message": "x" }
           }
         ]
       }
     },
     "answer": { "refused": { "code": "LeaseLost" } }
   }
   ```

   Why (`retry`): the first attempt landed; only its answer was lost.

3. Write the events at head+1 onward, in order; make the request's lease current.

   <a id="log.append.atomic"></a>
   **log.append.atomic** · MUST · rows — A batch is appended atomically or not at all.

   <a id="log.append.answers.written"></a>
   **log.append.answers.written** · MUST · rows — An append with events that no case of [log.append.answers](#log.append.answers) answers is written: its events take the seqs after the head and its lease becomes the current one.

   Example `log/append-verdict.jsonl#an-append-under-a-newer-lease`:

   ```json
   {
     "given": {
       "head": 5,
       "current": 2,
       "request": {
         "runId": "run-a",
         "lease": 3,
         "expectedSeq": 5,
         "events": [
           {
             "v": 1,
             "runId": "run-a",
             "id": "x",
             "at": "2026-11-24T10:00:00.000Z",
             "actor": { "executorId": "executor-a", "lease": 3 },
             "kind": "checkpoint",
             "data": { "message": "x" }
           }
         ]
       }
     },
     "answer": "write"
   }
   ```

   <a id="port.log.append.kept"></a>
   **port.log.append.kept** · MUST · rows — `v` (the format) and `at` are the writer's and kept as given.

4. Answer `{ ok: true, head }` with the new head.

   <a id="log.append.idempotent"></a>
   **log.append.idempotent** · MUST · rows — A retried append whose event ids are already in the log at the same positions succeeds without writing.

Throughout:

[log.append.only](../common/log.md#log.append.only) · MUST · rows — No event is ever updated or deleted.

## port

<a id="port.log.new-event"></a>
**port.log.new-event** · MUST · rows

Type: [`NewEvent`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#new-event-whole`:

```json
{
  "given": {
    "shape": "NewEvent",
    "value": {
      "v": 1,
      "runId": "r",
      "id": "e",
      "at": "2026-11-24T10:00:00.000Z",
      "causationId": "c",
      "actor": { "executorId": "x", "lease": 1 },
      "prev": "p",
      "proof": { "key": "k", "sig": "s" },
      "kind": "checkpoint",
      "data": { "message": "m" }
    }
  },
  "answer": "accepted"
}
```

<a id="port.log.append.blobs-kept"></a>
**port.log.append.blobs-kept** · MUST · rows — An event's `blobs` round-trips unchanged.

<a id="port.log.append.no-interleave"></a>
**port.log.append.no-interleave** · MUST · rows — Concurrent appenders with distinct tokens never interleave.

<a id="port.log.owed.never-store"></a>
**port.log.owed.never-store** · MUST · rows — `owed: true` is never a store's.

<a id="port.log.list.with-events"></a>
**port.log.list.with-events** · MUST · rows — `listRuns` lists the runs whose head is above 0, so a run that has only been fenced is not listed.

<a id="port.log.list.order"></a>
**port.log.list.order** · MUST · rows — `listRuns` lists the runs in the order they last changed: a run moves to the end of the listing with each append that adds events, so it is listed once, where it last changed.

<a id="port.log.list.newest"></a>
**port.log.list.newest** · MUST · rows — With `newest` the order is reversed.

<a id="port.log.list.page"></a>
**port.log.list.page** · MUST · rows — A page holds at most `limit` runs, and every page that is not empty carries a `cursor`.

<a id="port.log.list.cursor"></a>
**port.log.list.cursor** · MUST · rows — Asking again with a page's `cursor`, and the same filter, lists the runs that changed after the last run of that page (before it, with `newest`).

<a id="port.log.list.follows"></a>
**port.log.list.follows** · MUST · rows — A reader that keeps asking with the cursor it was given misses no run that changes, while others append, and a run that changed twice since it last asked comes once.

<a id="port.log.list.live"></a>
**port.log.list.live** · MUST · rows — With `live`, `listRuns` lists only runs whose log holds no terminal event.

<a id="port.log.list.labels"></a>
**port.log.list.labels** · MUST · rows — With `labels`, `listRuns` lists only runs whose `run.started` carries every one of those labels.

<a id="port.log.delete.all"></a>
**port.log.delete.all** · MUST · rows — `delete` removes everything the store keeps of a run: its events, its token and its place in the listing, so its head is 0 again and it is not listed.

<a id="port.log.delete.no-other"></a>
**port.log.delete.no-other** · MUST · rows — `delete` removes a run's whole log and no other's.

<a id="port.log.delete.absent"></a>
**port.log.delete.absent** · MUST · rows — Deleting a run the store does not hold does nothing.

<a id="port.log.parse-append"></a>
**port.log.parse-append** · MUST · rows — `parseAppendRequest` checks an `AppendRequest` and adds the rules of [log.append.well-formed](#log.append.well-formed) a schema cannot state.

Example `parse/appends.jsonl#a-well-formed-append`:

```json
{
  "given": {
    "value": {
      "runId": "r",
      "expectedSeq": 0,
      "lease": 1,
      "events": [
        {
          "v": 1,
          "runId": "r",
          "id": "r-e1",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "hub", "lease": 1 },
          "kind": "run.started",
          "data": {
            "directorRef": "p",
            "trigger": { "type": "manual", "payload": null }
          }
        }
      ]
    }
  },
  "answer": "accepted"
}
```

<a id="port.log.read.max-bytes"></a>
**port.log.read.max-bytes** · MUST · rows — `maxBytes`, at least 1, is for a reader with little room: a `read` stops before the events it answers would sum to more than `maxBytes` UTF-8 bytes of JCS.

Why: `maxBytes` is for a reader with little room.

<a id="port.log.read.max-bytes.one"></a>
**port.log.read.max-bytes.one** · MUST · rows — A `read` with `maxBytes` always answers at least one event, so an event larger than the bound is answered alone and a reader always moves on (`withinBytes(items, maxBytes?)`).

Why: so a reader always moves on (`withinBytes(items, maxBytes?)`).

<a id="port.log.read.max-bytes.pull"></a>
**port.log.read.max-bytes.pull** · MUST · rows — `pull` takes `maxBytes` by the same rule over inputs.

## blob

<a id="blob.entry.refused"></a>
**blob.entry.refused** · MUST · rows

| key           | when                                                                                        | answer                                                                    | message                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `no-position` | an append of an event whose `blobs` names a path that is not a payload position of its kind | the call rejects with an `Error`, and the store writes none of the append |                                                                                           |
| `twice`       | an append of an event whose `blobs` names one path twice                                    | the call rejects with an `Error`, and the store writes none of the append |                                                                                           |
| `not-empty`   | an append of an event that holds anything but the empty value at a path its `blobs` names   | the call rejects with an `Error`, and the store writes none of the append | `data.<path> must be empty, its value in the blob blobs names: append an event as stored` |

## integrity

<a id="integrity.optional.store"></a>
**integrity.optional.store** · MUST · rows — A log store keeps the integrity envelope fields as it keeps the rest of an event and never reads them.

<a id="integrity.door.retry.answer"></a>
**integrity.door.retry.answer** · MUST · rows — The store finds a retry's ids in place and answers `{ ok: true, head }` as [log.append.idempotent](#log.append.idempotent) says, whatever a randomized signature made of the second seal, and keeps the first.

## log

<a id="log.append.lease.carried"></a>
**log.append.lease.carried** · MUST · rows — An append carries its lease, an integer.

<a id="log.append.lease.current"></a>
**log.append.lease.current** · MUST · rows — The current lease is the greatest the store has accepted for that run.

Example `log/append-verdict.jsonl#a-lower-lease`:

```json
{
  "given": {
    "head": 5,
    "current": 2,
    "request": {
      "runId": "run-a",
      "lease": 1,
      "expectedSeq": 5,
      "events": [
        {
          "v": 1,
          "runId": "run-a",
          "id": "x",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "executor-a", "lease": 1 },
          "kind": "checkpoint",
          "data": { "message": "x" }
        }
      ]
    }
  },
  "answer": { "refused": { "code": "LeaseLost" } }
}
```

<a id="log.append.lease.no-port"></a>
**log.append.lease.no-port** · MUST · unobservable — The store never sees the lease port and never reads lease storage.

<a id="log.append.fencing"></a>
**log.append.fencing** · MUST · rows — An append with no events is a fencing append. It checks only the lease. It may omit `expectedSeq`, and one it names is not checked.

Example `log/append-verdict.jsonl#a-fencing-append-naming-a-wrong-head`:

```json
{
  "given": {
    "head": 5,
    "current": 2,
    "request": { "runId": "run-a", "lease": 3, "expectedSeq": 1, "events": [] }
  },
  "answer": "write"
}
```

<a id="log.append.fencing.effect"></a>
**log.append.fencing.effect** · MUST · rows — A fencing append whose lease is not lower than the current one becomes the current lease, and nothing is written.

Example `log/append-verdict.jsonl#a-fencing-append`:

```json
{
  "given": {
    "head": 5,
    "current": 2,
    "request": { "runId": "run-a", "lease": 3, "events": [] }
  },
  "answer": "write"
}
```

<a id="log.read.ordered"></a>
**log.read.ordered** · MUST · rows — A store returns events in `seq` order from any `fromSeq`.

<a id="log.read.head"></a>
**log.read.head** · MUST · rows — A store can report the head without reading.

<a id="log.read.no-lease"></a>
**log.read.no-lease** · MUST · rows — Reading does not require the lease.

<a id="log.append.answers.repeated"></a>
**log.append.answers.repeated** · MUST · rows — An append that names one event id twice is answered `DuplicateEvent`, though the log holds neither, once no earlier case of [log.append.answers](#log.append.answers) applies.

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

[port.ops.context.key.not-input](adapter.md#port.ops.context.key.not-input) · MUST · rows — A module op's idempotency `key` ([module.key.default](executor.md#module.key.default)) is never part of the input.

[port.ops.context.key.may](adapter.md#port.ops.context.key.may) · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

[port.ops.four-shapes](adapter.md#port.ops.four-shapes) · MUST · rows — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

[port.ops.issued-same](adapter.md#port.ops.issued-same) · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

[port.ops.recorded-same](adapter.md#port.ops.recorded-same) · MUST · rows — Output and recorded output are the same for every op but `secrets.seal`.

[port.ops.table](adapter.md#port.ops.table) · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../reference/protocol.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

[port.ops.hydrate.same](adapter.md#port.ops.hydrate.same) · MUST · rows — The same log always hydrates to the same input.

[port.ops.hydrate.inference](adapter.md#port.ops.hydrate.inference) · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

[port.ops.hydrate.idempotent](adapter.md#port.ops.hydrate.idempotent) · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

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
