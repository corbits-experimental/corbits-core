# Every role: format

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [format.protocol-version](#formatprotocol-version)
- [format.number](#formatnumber)
- [format.names](#formatnames)
- [format.v](#formatv)
- [format.closed](#formatclosed)
- [format.open](#formatopen)
- [format.carried](#formatcarried)
- [format.changes](#formatchanges)
- [format.module-changes-none](#formatmodule-changes-none)
- [format.unknown](#formatunknown)
- [format.negotiated](#formatnegotiated)
- [format.frozen](#formatfrozen)
- [format.unfrozen](#formatunfrozen)

## format.protocol-version

<a id="format.protocol-version.not-logged"></a>
**format.protocol-version.not-logged** · MUST · unobservable — `PROTOCOL_VERSION` is not recorded in a log.

## format.number

<a id="format.number"></a>
**format.number** · MUST · rows — `FORMAT` is a positive integer, 1 in this document.

Type: [`FORMAT`](../../EXPORTS.md)

Example `protocol/constants.jsonl#format-1`:

```json
{
  "given": {},
  "answer": {
    "format": 1,
    "maxDepth": 64,
    "maxEventBytes": 262144,
    "maxBlobBytes": 67108864,
    "spillOverBytes": 16384,
    "viewNames": [
      "status",
      "steps",
      "conversation",
      "inFlight",
      "gates",
      "signals",
      "timers",
      "children",
      "messages",
      "usage",
      "isolation",
      "tools"
    ],
    "headLength": "corbits-head-length"
  }
}
```

## format.names

<a id="format.names"></a>
**format.names** · MUST · unobservable — `FORMAT` names everything a log is made of: the envelope's fields, the kernel's kinds and the keys of each payload, the kind grammar and the module wrappers, and what a chain covers.

## format.v

<a id="format.v.writer"></a>
**format.v.writer** · MUST · rows — The writer of an event sets `v` to the format it writes: `startRun`, the executor and `applyDecision`. A fork writes none anew ([format.v.fork](../roles/node.md#format.v.fork)).

<a id="format.v.never-decreases"></a>
**format.v.never-decreases** · MUST · unobservable — Along a log `v` never decreases.

## format.closed

<a id="format.closed"></a>
**format.closed** · MUST · rows — Every object the format names takes exactly the keys it names: the envelope, `actor`, `proof`, the payload of every kernel kind and every shape nested in one, the four module wrappers, and a `NewInput`.

Example `parse/refused.jsonl#an-unknown-envelope-key`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" },
    "extra": 1
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="format.closed.parse"></a>
**format.closed.parse** · MUST · rows — `parseEvent` refuses a key beyond the keys the format names and names the key (`data.customer must be removed`).

Example `parse/refused.jsonl#a-trigger-with-a-stray-key`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "id": "e1",
    "at": "2026-12-09T10:00:00.000Z",
    "actor": { "executorId": "x", "lease": 1 },
    "seq": 1,
    "kind": "run.started",
    "data": {
      "directorRef": "d",
      "trigger": { "type": "manual", "payload": null, "customer": "c" }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## format.open

<a id="format.open.slots"></a>
**format.open.slots** · MUST · rows — The format is open only where a field is typed `unknown` or is a record of any fields:

| slot                                                 |
| ---------------------------------------------------- |
| `trigger.payload`                                    |
| a gate's `request`                                   |
| a signal's `payload`                                 |
| `ToolResult.detail`                                  |
| a tool call's `arguments` and a structured result    |
| a message's `payload`                                |
| the `data`, `input` and `output` of a module wrapper |

Example `parse/valid.jsonl#trigger-payload-holds-anything`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 1,
    "id": "run-answer-e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "publisher",
      "trigger": {
        "type": "message",
        "payload": { "anything": [1, "two", null, { "at": "all" }] }
      }
    }
  },
  "answer": "accepted"
}
```

<a id="format.open.own-data"></a>
**format.open.own-data** · MUST · rows — A slot holds a product's or a module's own data; the kernel never reads into one.

## format.carried

<a id="format.carried"></a>
**format.carried** · MUST · rows — `principal`, `labels`, `pool` and `sigs` are keys of the format whose values the kernel never reads; a node reads `pool` to choose who runs a run ([run.pool.offered](../roles/node.md#run.pool.offered)).

<a id="format.carried.typed"></a>
**format.carried.typed** · MUST · rows — `principal`, `labels`, `pool` and `sigs` are not slots: each is typed and closed.

Example `parse/refused.jsonl#a-sigs-entry-holding-a-key-beyond-key-and-sig`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 1,
    "id": "run-answer-e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "publisher",
      "trigger": {
        "type": "message",
        "payload": { "text": "Publish the tides post." }
      },
      "principal": "ops",
      "sigs": [{ "key": "a", "sig": "a", "extra": 1 }]
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="format.carried.sigs-place"></a>
**format.carried.sigs-place** · MUST · rows — `sigs` is the one place a party's signatures go, beside a `principal` and nowhere else.

Example `parse/refused.jsonl#sigs-on-run-completed-where-no-principal-goes`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 18,
    "id": "run-answer-e18",
    "at": "2026-11-24T10:00:17.000Z",
    "causationId": "run-answer-e15",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "run.completed",
    "data": {
      "output": { "ref": "text:The post is live." },
      "sigs": [{ "key": "a", "sig": "a" }]
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## format.changes

<a id="format.changes"></a>
**format.changes** · MUST · unobservable — Anything a reader must know to compute the kernel's state or check a chain changes `FORMAT`: an envelope field, a kernel kind, a key of a kernel payload, the meaning of any of them, the grammar, what the chain covers.

## format.module-changes-none

<a id="format.module-changes-none"></a>
**format.module-changes-none** · MUST · unobservable — Anything a reader need not know to compute the kernel's state or check a chain is a module and changes no format.

## format.unknown

<a id="format.unknown.parse"></a>
**format.unknown.parse** · MUST · rows — `parseEvent` answers the `unsupported-format` refusal as an issue.

Example `parse/refused.jsonl#parseevent-refuses-an-event-of-format-2`:

```json
{
  "given": {
    "v": 2,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "unsupported-format" } }
}
```

<a id="format.unknown.readers"></a>
**format.unknown.readers** · MUST · rows — `readRun`, `forkRun` and `verifyLog` answer the `unsupported-format` refusal as their refusal.

Example `reads/read-run.jsonl#a-log-of-a-newer-format`:

```json
{
  "given": {
    "events": [
      {
        "v": 2,
        "runId": "r",
        "id": "e1",
        "at": "2026-11-24T10:00:00.000Z",
        "actor": { "executorId": "hub", "lease": 1 },
        "kind": "run.started",
        "data": {
          "directorRef": "p",
          "trigger": { "type": "manual", "payload": null }
        },
        "seq": 1
      }
    ]
  },
  "answer": {
    "error": {
      "code": "unsupported-format",
      "message": "seq 1: format 2, and this reader reads up to 1"
    }
  }
}
```

## format.negotiated

<a id="format.negotiated"></a>
**format.negotiated** · MUST · unobservable — No version but the format is negotiated between a hub and its workers, which may be of different releases.

## format.frozen

<a id="format.frozen"></a>
**format.frozen** · MUST · unobservable — 1.0.0 freezes format 1.

## format.unfrozen

<a id="format.unfrozen"></a>
**format.unfrozen** · MUST · unobservable — Before 1.0.0 format 1 is closed but not frozen: a minor bump may change it, and logs written before it do not carry over.

| release | what it did                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0.17.0  | changed it: `sigs` on `run.started`, `GateAnswer` and `input.cancel`, and every principal id 1 to 256 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.18.0  | renamed who acted from `by` to `principal` on `run.started`, every input and `GateAnswer`; `by` now names only a step, on `step.skipped` and `cancel.propagated`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.19.0  | renamed the asking agent from `principal` to `agent` in port inputs: the `access.decide` request, on `intent.access.decide`, and the `secrets.resolve` and `secrets.seal` inputs, on their intents; the run's `principal` is who the work is for.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.20.0  | let `sigs` go wherever a `principal` goes: on `input.message`, `input.signal` and a module's input too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 0.21.0  | removed `signatureStatus` from `InboundMessage`: what the node found of a message's sender is the input's `principal` and `sigs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.23.0  | made every input id non-empty and refused a `causationId` on `run.started`, an intent and an input.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 0.24.0  | added `rule` to a `Failure` and to `input.refused`, naming the transition rule an `invalid-transition` broke, refused an integer outside ±(2^53 − 1), and refused a step's first `step.started` at an attempt other than 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 0.25.0  | made every `directorRef` a name and added name patterns and access words.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 0.26.0  | replaced the actor's lease token with `lease`, an integer of at least 1, and made `executorId` a name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.27.0  | made sealing the node's alone: its door, `withIntegrity`, links and proves every fresh event; a writer sends its events bare, and an executor's append that carries `prev` or `proof` is refused. `StartNode.integrity`, `ExecutorOptions.integrity` and the failure codes `chain-broken` and `untrusted` went with it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 0.28.0  | added `pool` to `run.started` and `child.spawned`: where a run runs, which a node reads to offer it only to an executor whose credential lists the pool; a report's `unserved` became a list of addresses, `{ ref, pool? }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 0.29.0  | added `scheduleToStartMs` to `run.started` and `child.spawned` and the failure code `schedule-to-start-exceeded`: a node fails a run no executor took in that time, and bounded every event and body at 64 arrays and objects deep.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 0.30.0  | named each operation of the storage ports and `work` and who calls it, added `work.identity`, made ids opaque with `_` the node's to mint and names 1 to 100 characters, and made spilling and measuring the node's alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 0.31.0  | split the remote binding into operations, a codec and a transport.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 0.32.0  | took bytes out of every codec: a blob is put and read one per call as raw bytes, and media and attachments became `BlobDescriptor { blob, mediaType, size }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 0.33.0  | made erasure a record, `values.erased`, appended before anything is deleted, made every hand-off of a blob a copy salted anew, and had the node seal a fork afresh and label every root start `run.root`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 0.34.0  | made a child's end an input of its own, `input.childEnded`, recorded in the parent's `children` view.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 0.35.0  | made a stale timer firing no record: it is acked unrecorded, and `NodeDuties` gained `ack`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 0.36.0  | made an ended run owe each live child a cancel, and a fork owe nothing for the children it copied.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 0.37.0  | made the lease's `abandoned` and the inbox's `waiting` answer how long each run has waited.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 0.38.0  | made `scheduleToStartMs` bound every wait of a run's work for an executor, not only its start: past it the node settles the run, cancelled after a queued cancel, else failed `schedule-to-start-exceeded`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 0.39.0  | bounded a queued cancel on a run that gives no `scheduleToStartMs` by `CANCEL_SCHEDULE_TO_START_MS`, so a cancel always lands and every run can be erased.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 0.40.0  | let an erasure name bytes by their blob, `{ blob }` beside `{ seq, path }` in `ValueRef`, at any spill threshold, and a record names each bytes blob it takes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 0.41.0  | split the node's failure of an unserved run in two: `schedule-to-start-exceeded` when its log is `run.started` alone, `unserved-after-start` otherwise, with the transition rule `unserved-codes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 0.42.0  | let a put state no size, its bytes counted as they come, and answered every put `{ blob, size }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.43.0  | added `except` to `blobs.delete` and `eraseUnnamed`, and made `deleteRun` of an id with no log remove what was put and queued under it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 0.44.0  | had `eraseUnnamed` fence the log before it reads the names, a push read the run again and take back an input to a run erased whole, answered `no-such-run`, a node ending an unserved run ack a timer's firing unrecorded rather than refuse it, and a node delete what the inputs it refuses spilled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.45.0  | added `close` to the inbox and blob ports and the failure code `run-closed`: `eraseRun` closes both stores before it records, and `deleteRun` closes them after its retire, so an input or bytes that race either are refused rather than kept; a push no longer reads the run again. `lease.release` answers `ReleaseResult`, `LeaseLost` for a stale lease, and `deleteRun` stops `run-busy` on it.                                                                                                                                                                                                                                                                                                                                                                                      |
| 0.46.0  | added `cycleTurns` and `resting` to the usage view: the assistant turns since the run's first answered inference or an outside input that found it resting on a reply, and whether it rests on one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 0.47.0  | added `parentRunId` to `PortContext`: the run that started a child run, absent for a run no parent started, so a start an operator asks for is refused a `parent` trigger; `DELETE /runs/:id` settles the run it names, as the erase route does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 0.48.0  | added the decision `message.sent`, the view `messages` it folds to, and `fromRunId` on `InboundMessage`: a run speaks to its parent and its live children.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 0.49.0  | added `input` to `child.cancelRequested`, a module's input that the node pushes to the child in place of a cancel, and `cancelInput` to the child's view; `retryable` and `retryAfterMs` to the `error` of a `ToolResult`; `parked` to `gate.opened`, the hashes by which a node gives a parked run back to the version it went on under; and to the views `previousHash` of the run's status and `settledSeq` of a step. Refused an `input.signal` named `input.message`, the name under which a run now awaits a message, and took the outcome of an intent in flight though the latest `director.resolved` no longer declares its module. A report's `waitingOn` is `message`, no longer `signal`, for a run that awaits that name, and `textOf` writes a structured result as its JCS. |
