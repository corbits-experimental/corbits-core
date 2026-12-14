# Role: log-store

Generated from the rule records. Do not edit. Protocol 0.47.0.

A log store keeps each run's log: it appends, fences, reads and lists, and never updates or deletes one event.

## Contents

- [Procedures](#procedures)
  - [port.log.append](#port.log.append)
- [adapter](#adapter)
- [port](#port)
- [erase](#erase)
- [format](#format)
- [integrity](#integrity)
- [log](#log)
- [every adapter](#every-adapter)

## Procedures

| procedure                           | what it does                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| [port.log.append](#port.log.append) | `append` checks the request, answers by the verdict, and writes all of the batch or none. |

### port.log.append

<a id="port.log.append"></a>
**port.log.append** · MUST · unchecked — `append` checks the request, answers by the verdict, and writes all of the batch or none.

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

   <a id="port.log.append.seq"></a>
   **port.log.append.seq** · MUST · rows — The store assigns `seq`.

   <a id="port.log.append.kept"></a>
   **port.log.append.kept** · MUST · rows — `v` (the format) and `at` are the writer's and kept as given.

4. Answer `{ ok: true, head }` with the new head.

   <a id="log.append.idempotent"></a>
   **log.append.idempotent** · MUST · rows — A retried append whose event ids are already in the log at the same positions succeeds without writing.

Throughout:

[log.append.only](../common/log.md#log.append.only) · MUST · unchecked — No event is ever updated or deleted.

## adapter

<a id="adapter.log-store.memory.frozen"></a>
**adapter.log-store.memory.frozen** · MUST · ts — In `log-store-memory` events are frozen as they come in (the caller's objects too) and read out as stored, so a caller cannot rewrite history.

Why: so a caller cannot rewrite history.

<a id="adapter.log-store.token"></a>
**adapter.log-store.token** · MUST · ts — A store keeps a run's current token beside its log (`head.json`, `log_heads`).

Why: with [log.append.lease.no-port](#log.append.lease.no-port), any log store works with any lease adapter.

<a id="adapter.log-store.rev"></a>
**adapter.log-store.rev** · MUST · ts — Each store numbers every append that adds events from one counter and keeps a run's latest number, whether it has ended and its `run.started` labels beside its log:

| store               | kept in                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| memory              | a map                                                                                        |
| jsonl               | `rev`, `ended` and `labels` in `head.json` with the counter in `<dir>/rev.json` under a lock |
| sqlite and postgres | a `log_runs` table (`rev` unique, `ended`) with a `log_labels` table                         |

<a id="adapter.log-store.rev.postgres"></a>
**adapter.log-store.rev.postgres** · MUST · unchecked — `log-store-postgres` takes the counter from a one-row `log_rev` table, which serializes appends that add events.

<a id="adapter.log-store.cursor"></a>
**adapter.log-store.cursor** · MUST · ts — A `listRuns` cursor ([port.log.list.cursor](#port.log.list.cursor)) is the number of the run's latest append that added events, so a page resumes after the last run it listed.

<a id="adapter.log-store.delete"></a>
**adapter.log-store.delete** · MUST · ts — A log store's `delete` ([port.log.delete.all](#port.log.delete.all)) removes a map's entries, the run's directory in `log-store-jsonl`, its rows in sqlite and postgres.

## port

<a id="port.log.interface"></a>
**port.log.interface** · MUST · unchecked — `LogStore`, the store of record, is not driven by intents.

```ts
interface LogStore {
  append(req: AppendRequest, signal?): Promise<AppendResult>;
  read(req: ReadRequest, signal?): Promise<Event[]>;
  head(req: HeadRequest, signal?): Promise<number>; // 0 for an unknown run
  listRuns(req: ListRunsRequest, signal?): Promise<ListRunsResult>;
  delete(req: DeleteRunRequest, signal?): Promise<void>;
}
type AppendRequest = {
  runId;
  expectedSeq?: number; // omitted only on a fencing append
  lease: number;
  events: NewEvent[];
};
type AppendResult =
  { ok: true; head: number; owed?: true } | { ok: false; error: AppendError };
type AppendError =
  | "LeaseLost"
  | "SequenceConflict"
  | "DuplicateEvent"
  | "ChainBroken" // only from a node's door, withIntegrity
  | "RunErased"; // only from a node's withSpill, for a run erased whole
type ReadRequest = {
  runId;
  fromSeq?: number;
  limit?: number;
  maxBytes?: number;
};
type HeadRequest = { runId };
type ListRunsRequest = {
  cursor?: string;
  limit?: number;
  live?: boolean;
  newest?: boolean;
  labels?: Labels;
};
type ListRunsResult = { runIds: RunId[]; cursor?: string };
type DeleteRunRequest = { runId };
```

<a id="port.log.new-event"></a>
**port.log.new-event** · MUST · types

Type: [`NewEvent`](../../EXPORTS.md)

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

## erase

<a id="erase.unnamed.no-except"></a>
**erase.unnamed.no-except** · MUST · rows — A store that does not know `except` refuses it, `invalid-request`, deleting nothing, rather than delete the run's content.

## format

<a id="format.v.store"></a>
**format.v.store** · MUST · unchecked — A store keeps `v` as given, and every integrity scheme covers it ([integrity.covers.format](../common/integrity.md#integrity.covers.format)).

## integrity

<a id="integrity.optional.store"></a>
**integrity.optional.store** · MUST · rows — A log store keeps the integrity envelope fields as it keeps the rest of an event and never reads them.

<a id="integrity.door.retry.answer"></a>
**integrity.door.retry.answer** · MUST · ts — The store finds a retry's ids in place and answers `{ ok: true, head }` as [log.append.idempotent](#log.append.idempotent) says, whatever a randomized signature made of the second seal, and keeps the first.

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
**log.append.lease.no-port** · MUST · unchecked — The store never sees the lease port and never reads lease storage.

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
**log.read.no-lease** · MUST · unchecked — Reading does not require the lease.

<a id="log.append.answers.repeated"></a>
**log.append.answers.repeated** · MUST · rows — An append that names one event id twice is answered `DuplicateEvent`, though the log holds neither, once no earlier case of [log.append.answers](#log.append.answers) applies.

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

## every adapter

[adapter.no-opinion](adapter.md#adapter.no-opinion) · MUST · unchecked — An adapter has no opinion about runs, directors or other adapters.

[adapter.convention.factory](adapter.md#adapter.convention.factory) · MUST · unchecked — An adapter exports one factory, `create<Port><Name>`, taking one options object (`<Port><Name>Options`), or nothing when it has no options, defaulting to `{}` when every option is optional.

[adapter.convention.factory.returns](adapter.md#adapter.convention.factory.returns) · MUST · unchecked — An adapter's factory returns its port; what a caller may use beside the port (a test seam, a receive entry point) is intersected with it, as `Messaging & { sent }`, never a wrapper holding the port.

[adapter.convention.fetch](adapter.md#adapter.convention.fetch) · MUST · unchecked — An adapter that calls out over HTTP takes `fetch?: Fetch`, the kit's `(url: string, init?: RequestInit) => Promise<Response>`, defaulting to the global fetch; the global fetch and any shim of it fit.

[adapter.convention.app-owned](adapter.md#adapter.convention.app-owned) · MUST · ts — A database or client an app builds (a `bun:sqlite` `Database`, a `postgres` client) is the app's to dispose: the adapters it is passed to never close it.

[adapter.convention.codes](adapter.md#adapter.convention.codes) · MUST · unchecked — Any code an adapter produces other than those of [failure.codes](../common/failure.md#failure.codes) is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories), the one place adapter codes are listed.

[adapter.convention.builders](adapter.md#adapter.convention.builders) · MUST · unchecked — An adapter builds a Failure with the protocol's `failure`, a failed result with `failed`, and an aborted one with `aborted`.

[adapter.convention.tool-codes](adapter.md#adapter.convention.tool-codes) · MUST · unchecked — Any `error.code` a tools adapter sets other than `not-found` is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories) too.

[adapter.convention.secret](adapter.md#adapter.convention.secret) · MUST · rows — A key, token or password an adapter is constructed with never appears in a result, a Failure message or an event.

[adapter.store.backing](adapter.md#adapter.store.backing) · MUST · ts — Each lease and inbox adapter is backed:

[adapter.store.clock](adapter.md#adapter.store.clock) · MUST · rows — The lease and inbox adapters take `clock?: Clock` (the protocol's `() => Date`, [port.clock](../common/port.md#port.clock)), which says when a lease runs out and when a delayed input falls due.

[adapter.sql.tables](adapter.md#adapter.sql.tables) · MUST · ts — Each sqlite and postgres adapter creates and owns its own tables.

[adapter.sql.migrate](adapter.md#adapter.sql.migrate) · MUST · ts — The postgres adapters migrate on first use, each under its own advisory lock id.

[adapter.store.families](adapter.md#adapter.store.families) · MUST · unchecked — The families mix: a jsonl log store with a postgres lease is as valid as one family throughout.

[adapter.listen.memory](adapter.md#adapter.listen.memory) · MUST · ts — `listen` ([port.lease.listen](lease.md#port.lease.listen), [port.inbox.listen](inbox.md#port.inbox.listen)) wakes on the change itself in the memory adapters: a push or a delayed input falling due for the inbox, an unfinished release or a lease running out for the lease.

[adapter.listen.polling](adapter.md#adapter.listen.polling) · MUST · ts — The fs, sqlite and postgres adapters, which another process may write, listen by polling every 250 ms (`listenByPolling` from the kit), which a spurious wake allows ([port.lease.listen.spurious](lease.md#port.lease.listen.spurious)).

[adapter.sidecar.tools](adapter.md#adapter.sidecar.tools) · MUST · unchecked — A sidecar's tools are the kit's `Tool`s, the same values `createToolsFromHandlers` takes, and read delivered material with `credential(name)` ([sidecar.material.by-name](../common/sidecar.md#sidecar.material.by-name)).

[adapter.sidecar.run](adapter.md#adapter.sidecar.run) · MUST · ts — `runSidecar({ tools })` is the whole sidecar side of the control channel for a command of one's own: [sidecar.key](../common/sidecar.md#sidecar.key), [sidecar.hello-first](../common/sidecar.md#sidecar.hello-first), [sidecar.deliver.open](../common/sidecar.md#sidecar.deliver.open), [sidecar.call.run](../common/sidecar.md#sidecar.call.run), [sidecar.call.concurrent](../common/sidecar.md#sidecar.call.concurrent) and [sidecar.stop](../common/sidecar.md#sidecar.stop).

[adapter.sidecar.reference](adapter.md#adapter.sidecar.reference) · MUST · ts — The kit's reference sidecar is `runSidecar` with no tools, run from source (`sidecarChildSource`).

[failure.codes.owners](adapter.md#failure.codes.owners) · MUST · unchecked — An adapter never produces these codes otherwise:

[failure.codes.adapter](adapter.md#failure.codes.adapter) · MUST · rows — An adapter uses the other codes for the cases the table names.

[failure.codes.adapter-own](adapter.md#failure.codes.adapter-own) · MAY · unchecked — An adapter may add its own codes; [adapter.factories](../reference/adapters.md#adapter.factories) lists those this repository's adapters add.

[port.ops.data-only](adapter.md#port.ops.data-only) · MUST · unchecked — Operations never receive ports, a callback into the executor, or the log: data in, data out.

[port.factory.composes](adapter.md#port.factory.composes) · MAY · unchecked — A factory that builds an adapter may compose other ports (a secrets adapter built on a `Crypto`).

[port.failure.returned](adapter.md#port.failure.returned) · MUST · unchecked — A port never throws for a domain failure; it returns `Failure`.

[port.failure.programming](adapter.md#port.failure.programming) · MAY · unchecked — A port may throw for a programming error.

[port.signal.none](adapter.md#port.signal.none) · MUST · unchecked — On the log store, lease, inbox and blobs a call without an `AbortSignal` is never aborted.

[port.abort.driven](adapter.md#port.abort.driven) · MUST · rows — A driven op whose signal is aborted returns `{ ok: false, error: { code: "aborted", message } }` and never throws, an already aborted one included, so a driven op begins with `if (signal.aborted) return aborted();`.

[port.failed](adapter.md#port.failed) · MUST · ts — The protocol exports `failed({ message, code?, retryable?, retryAfterMs? })`: `failure(...)` as a failed result, assignable to every `PortResult`.

[port.requests.schemas](adapter.md#port.requests.schemas) · MUST · types

[port.requests.counts](adapter.md#port.requests.counts) · MUST · rows — In the request types every count is a non-negative integer, and `ttlMs`, `max`, `fromSeq` and a `listRuns` `limit` are at least 1.

[port.ops.signature](adapter.md#port.ops.signature) · MUST · unchecked — A driven op is `(input, context, signal) => Promise<PortResult<Output>>`.

[port.ops.context](adapter.md#port.ops.context) · MUST · rows — `PortContext = { runId: RunId; intentId: IntentId; key?: string; directorRef: Name; principal?: string; labels?: Labels; parentRunId?: RunId; bytes: BytesReader }` names the call's run and intent, the run's director and, where the run says, who started it, its labels and its parent.

[port.ops.context.no-sigs](adapter.md#port.ops.context.no-sigs) · MUST · rows — A `PortContext` never names the run's `sigs`.

[port.ops.context.bytes](adapter.md#port.ops.context.bytes) · MUST · types

[port.ops.context.key.not-input](adapter.md#port.ops.context.key.not-input) · MUST · ts — A module op's idempotency `key` ([port.module.key](executor.md#port.module.key)) is never part of the input.

[port.ops.context.key.may](adapter.md#port.ops.context.key.may) · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

[port.ops.context.built](adapter.md#port.ops.context.built) · MUST · types

[port.ops.output.bytes](adapter.md#port.ops.output.bytes) · MUST · ts — A port's output names bytes it hands over with `bytes(source, mediaType)` ([blob.bytes.hand-over](executor.md#blob.bytes.hand-over)).

[port.ops.types](adapter.md#port.ops.types) · MUST · types

[port.ops.four-shapes](adapter.md#port.ops.four-shapes) · MUST · types — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

[port.ops.issued-same](adapter.md#port.ops.issued-same) · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

[port.ops.recorded-same](adapter.md#port.ops.recorded-same) · MUST · unchecked — Output and recorded output are the same for every op but `secrets.seal`.

[port.ops.table](adapter.md#port.ops.table) · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../common/kind.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

[port.ops.hydrate](adapter.md#port.ops.hydrate) · MUST · types

[port.ops.hydrate.same](adapter.md#port.ops.hydrate.same) · MUST · unchecked — The same log always hydrates to the same input.

[port.ops.hydrate.inference](adapter.md#port.ops.hydrate.inference) · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

[port.ops.hydrate.idempotent](adapter.md#port.ops.hydrate.idempotent) · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

[port.ops.hydrate.any-state](adapter.md#port.ops.hydrate.any-state) · MUST · rows — Any state of the run from its intent on hydrates an idempotent op alike.

[port.ops.hydrate.added](adapter.md#port.ops.hydrate.added) · MUST · ts — An op added as idempotent reads nothing a later event changes, and the protocol's tests fail for one that hydrates differently from a later state.

[port.ops.redact](adapter.md#port.ops.redact) · MUST · rows — `redactOutcome(port, op, output)` strips `envelope` from a seal output before append.

[port.ops.transient-of](adapter.md#port.ops.transient-of) · MUST · rows — `transientOf(port, op, output)` returns `Partial<{ envelopes: [hash, envelope][] }>`, the pair to remember from a seal output and nothing for any other op.

[port.shape.turn](adapter.md#port.shape.turn) · MUST · rows — `Turn` is one turn of a conversation:

[port.shape.block](adapter.md#port.shape.block) · MUST · rows — `ContentBlock` is one block of a turn, told apart by `type`:

[port.shape.block.signature](adapter.md#port.shape.block.signature) · MUST · rows — A `signature?` is an opaque provider signature, echoed back verbatim on later turns and never read by the protocol.

[port.shape.media-source](adapter.md#port.shape.media-source) · MUST · rows — `MediaSource` is where a media block's content is, told apart by `kind`; `mediaType` is a media type such as `image/png`:

[port.shape.image-block](adapter.md#port.shape.image-block) · MUST · ts — `imageBlock(descriptor)` builds an image block of bytes in the run's blobs, or of `bytes(source, mediaType)` a writer hands over.

[port.shape.media.read](adapter.md#port.shape.media.read) · MUST · rows — An inference adapter reads a `blob` source's bytes through `ctx.bytes` when it builds the provider's request (`mediaData`).

[port.shape.result-content.json](adapter.md#port.shape.result-content.json) · MUST · ts — An object `ResultContent` ([gate.result-content](../common/gate.md#gate.result-content)) the model reads as JSON text.

[port.shape.tool-call](adapter.md#port.shape.tool-call) · MUST · types — A `ToolCall` is a call of tool `name`, `id` naming it in its result.

[port.shape.tool-definition](adapter.md#port.shape.tool-definition) · MUST · types — A `ToolDefinition` is a tool as the model sees it; `inputSchema` is a JSON Schema of its `arguments`.

[port.shape.inference-options](adapter.md#port.shape.inference-options) · MUST · rows — `InferenceOptions` is per request; no other field is accepted:

[port.shape.inbound](adapter.md#port.shape.inbound) · MUST · rows — `InboundMessage` is a message that arrived (`input.message`, [input.message.no-kinds](../common/input.md#input.message.no-kinds), [input.principal](node.md#input.principal)):

[port.shape.message-id](adapter.md#port.shape.message-id) · MUST · rows — A message id (`messageId`, `inReplyTo`, `references`) is bare: no `<`, `>` or white space.

[port.shape.outbound](adapter.md#port.shape.outbound) · MUST · rows — `OutboundMessage` is a message to send (`messaging.send`):

[port.shape.attachment](adapter.md#port.shape.attachment) · MUST · rows — `Attachment` is a file in a message: a `BlobDescriptor` with its file name, `{ name: string; blob: BlobName; mediaType: MediaType; size }`.

[port.shape.send-receipt](adapter.md#port.shape.send-receipt) · MUST · rows — `SendReceipt` `{ messageId: message id; status: "delivered" | "queued" }` is what `messaging.send` answers.

[port.module.adapter](adapter.md#port.module.adapter) · MUST · types

[port.module.idempotent](adapter.md#port.module.idempotent) · MUST · ts — An idempotent op answers a second call with the same `key` as it answered the first.

[port.module.key.provider](adapter.md#port.module.key.provider) · MUST · unchecked — A provider's idempotency key is `key`.

[port.module.aborted](adapter.md#port.module.aborted) · MUST · ts — A module adapter's op answers an aborted signal with the `aborted` Failure.

[port.module.output](adapter.md#port.module.output) · MUST · ts — A module adapter's output must fit the op's output shape.

[port.module.checked-ports](adapter.md#port.module.checked-ports) · MUST · unchecked — Every node's `ports` (`ExecutorOptions`, `@corbits-experimental/core-local`'s, a worker's) is checked as written by `CheckedPorts`: under a port's name only that port, and under any other name only that module's adapter.

[port.module.checked-ports.refused](adapter.md#port.module.checked-ports.refused) · MUST · unchecked — Under `CheckedPorts`, `inferenc: ...`, a plain object, or one module's adapter under another's name does not compile.

[port.module.cases](adapter.md#port.module.cases) · MUST · unchecked — `moduleAdapterCases` takes the fixture `ModuleFixture = { module; calls }`, `calls` an input per op the adapter answers without error, and holds an adapter to:

[port.cancel.before](adapter.md#port.cancel.before) · MUST · rows — A call to the log store, lease, inbox, blobs or crypto that its caller cancelled before the port took it is refused `aborted` and changes nothing.

[port.cancel.held](adapter.md#port.cancel.held) · MUST · rows — A held call (a `pull` waiting with `waitMs`, a `listen`) cancelled while it waits is refused `aborted`.

[port.shared.one-store](adapter.md#port.shared.one-store) · MUST · rows — Every handle on one backing of a log store, lease, inbox or blob store is one store: a handle opened before or after a write reads it, and every rule of the port holds across handles.

[sidecar.spec.launch](adapter.md#sidecar.spec.launch) · MUST · ts — An isolation adapter interprets `command` or `image` as it launches (a subprocess, a container), and passes `env`.

[sidecar.spec.options](adapter.md#sidecar.spec.options) · MUST · ts — Limits and working directories are the adapter's options, not part of the request.

[sidecar.id.minted](adapter.md#sidecar.id.minted) · MUST · rows — The adapter mints the `SidecarId`.

[sidecar.adapter.ignores](adapter.md#sidecar.adapter.ignores) · MUST · ts — The adapter reads every line of the sidecar's stdout and ignores any that is not one of the messages of [sidecar.wire](../common/sidecar.md#sidecar.wire).

[sidecar.adapter.start](adapter.md#sidecar.adapter.start) · MUST · rows — The adapter answers `isolation.start` once `hello` arrives (`start-failed` if it does not within the adapter's own timeout).

[sidecar.adapter.deliver](adapter.md#sidecar.adapter.deliver) · MUST · rows — The adapter answers each `isolation.deliver` with the `delivered` or `refused` reply carrying the envelope's hash (a refusal is a `Failure`).

[sidecar.adapter.call](adapter.md#sidecar.adapter.call) · MUST · ts — The adapter sends each `isolation.call` as a `call` under an `id` distinct among the calls it has pending on that sidecar and answers it with the `result` carrying that `id`.

[sidecar.adapter.lost](adapter.md#sidecar.adapter.lost) · MUST · rows — Once the sidecar has died (exited or closed its stdin without being stopped), the adapter answers every delivery and call, pending or new, with `sidecar-lost`.

[sidecar.adapter.stop](adapter.md#sidecar.adapter.stop) · MUST · ts — On `isolation.stop` the adapter sends `stop` and ends the process itself if it has not exited after a grace period.

[sidecar.reference](adapter.md#sidecar.reference) · MUST · ts — An adapter given no `command` runs the kit's reference sidecar (`@corbits-experimental/core-adapter-kit`, inside the `image` where there is one), which holds what it opens and runs no tools.

[blob.bytes.port-read](adapter.md#blob.bytes.port-read) · MUST · types — A port reads bytes through its context, `ctx.bytes`.

[blob.bytes.absent](adapter.md#blob.bytes.absent) · MUST · rows — Bytes erased or never put fail the read `BytesAbsent`, and the call with code `absent`.

[input.id.encode-colon](adapter.md#input.id.encode-colon) · MUST · rows — Whoever keys a kernel input by an id from outside, such as a message's own id, encodes any colon in it (the HTTP and mail messaging adapters percent-encode `%` and `:`).

[integrity.door.adapters](adapter.md#integrity.door.adapters) · MUST · unchecked — The adapters themselves enforce nothing of the door's rules: the door in front of any of them does.

[log.append.no-secrets.adapters](adapter.md#log.append.no-secrets.adapters) · MUST · unchecked — Adapters that receive secret material never return it to the executor, so it cannot reach the log.
