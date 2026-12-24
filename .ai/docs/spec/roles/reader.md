# Role: reader

Generated from the rule records. Do not edit. Protocol 0.49.0.

A reader reads a run's log, in any language, and folds its views.

## Contents

- [Procedures](#procedures)
  - [reader.read](#reader.read)
- [port](#port)
- [wire](#wire)
- [erase](#erase)
- [format](#format)
- [integrity](#integrity)
- [party](#party)
- [run](#run)
- [value](#value)
- [view](#view)

## Procedures

| procedure                   | what it does                                             |
| --------------------------- | -------------------------------------------------------- |
| [reader.read](#reader.read) | A reader in another language reads a log in these steps. |

### reader.read

<a id="reader.read"></a>
**reader.read** · MUST · rows — A reader in another language reads a log in these steps.

1. Read `v` of each event first.

   <a id="reader.format.first"></a>
   **reader.format.first** · MUST · rows — Read `v` of each event first.

   Example `parse/refused.jsonl#a-newer-format`:

   ```json
   {
     "given": {
       "v": 2,
       "runId": "r",
       "id": "e1",
       "at": "2026-12-09T10:00:00.000Z",
       "actor": { "executorId": "x", "lease": 1 },
       "seq": 1,
       "kind": "run.started",
       "data": {
         "directorRef": "d",
         "trigger": { "type": "manual", "payload": null }
       }
     },
     "answer": { "refused": { "code": "unsupported-format" } }
   }
   ```

   <a id="reader.format.unknown"></a>
   **reader.format.unknown** · MUST · rows — A value of `v` the reader does not know ends the read: report the seq and the value, and compute nothing from the log.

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

2. Check each event against the JSON Schema of its format (`schema/protocol.schema.json`, the variant of its `kind`), its patterns [kind.schema.patterns](../reference/protocol.md#kind.schema.patterns), its lengths [kind.schema.code-points](../common/kind.md#kind.schema.code-points) and its integers [event.integer.read](../common/event.md#event.integer.read).

   <a id="reader.schema"></a>
   **reader.schema** · MUST · rows — Check each event against the JSON Schema of its format (`schema/protocol.schema.json`, the variant of its `kind`), its patterns [kind.schema.patterns](../reference/protocol.md#kind.schema.patterns), its lengths [kind.schema.code-points](../common/kind.md#kind.schema.code-points) and its integers [event.integer.read](../common/event.md#event.integer.read).

   Example `parse/refused.jsonl#`:

   ```json
   {}
   ```

   <a id="reader.unknown.refused"></a>
   **reader.unknown.refused** · MUST · rows — Refuse an unknown kind or an unknown key; do not ignore either.

   Example `parse/refused.jsonl#an-unknown-data-key`:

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
       "data": { "message": "x", "extra": 1 }
     },
     "answer": { "refused": { "code": "shape" } }
   }
   ```

3. Collect the declared module versions and read only the payloads it holds a schema for.

   <a id="reader.modules.declared"></a>
   **reader.modules.declared** · MUST · rows — Collect every `{ name, version }` from every `director.resolved`.

   <a id="reader.modules.reads"></a>
   **reader.modules.reads** · MUST · rows — For a module whose `moduleSchema` the reader holds, read that module's payloads only if every declared version of the name is the schema's `version` or in its `reads`.

   <a id="reader.modules.unknown"></a>
   **reader.modules.unknown** · MUST · rows — Otherwise list the versions as unknown and read none of them.

   <a id="reader.modules.kernel-same"></a>
   **reader.modules.kernel-same** · MUST · rows — The kernel's state is the same whether the reader reads a module's payloads or none of them.

4. Fetch and check each spilled value; report each absent one.

   <a id="reader.blobs.fetch"></a>
   **reader.blobs.fetch** · MUST · rows — To read the values ([blob.entry.empty](../common/blob.md#blob.entry.empty), [integrity.verify.as-stored](../common/integrity.md#integrity.verify.as-stored)), fetch each blob (`blobs/get`), check that SHA-256 of its bytes is the hex in `blob`, drop the first 16 bytes and parse the rest as JSON: that is the value at `path`.

   Example `blobs/names.jsonl#a-blob-s-name-is-sha256-hex-of-the-stored-bytes-the-salt-and`:

   ```json
   {
     "given": { "salt": "0123456789abcdef0123456789abcdef", "content": "6869" },
     "answer": {
       "blob": "sha256-85109c836068922fd44f048a6b8e120a7670f8209ee3bac4e1908513514dcac6",
       "size": 2
     }
   }
   ```

   <a id="reader.blobs.absent"></a>
   **reader.blobs.absent** · MUST · rows — A blob that is not there is an absent value: report it with its seq and path.

   <a id="reader.blobs.absent-module"></a>
   **reader.blobs.absent-module** · MUST · rows — Fold nothing of a module whose event lacks a blob.

## port

<a id="port.blobs.get.trusted"></a>
**port.blobs.get.trusted** · MUST · unobservable — A content or ranged read is trusted to the store and its transport (`conformance/blobs/ranges.jsonl`).

## wire

<a id="wire.http.range"></a>
**wire.http.range** · MUST · rows — A reader with little room reads a blob by range: the range it asks for is its window, and each range passes the door as any call does.

Why: a reader with little room takes a blob a window at a time.

## erase

<a id="erase.reader"></a>
**erase.reader** · MUST · unobservable — A reader cannot tell an erased value from a lost one, but the log says which were erased, when and by whom.

## format

<a id="format.cumulative"></a>
**format.cumulative** · MUST · unobservable — A format is cumulative: a reader of format N reads every event of a lower format as that format defined it.

<a id="format.unknown.refused"></a>
**format.unknown.refused** · MUST · rows — A reader that meets a `v` it does not know refuses the log there, with one refusal, the Failure `{ code: "unsupported-format", message: "seq <n>: format <v>, and this reader reads up to <N>" }`.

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

## integrity

<a id="integrity.tag.reader"></a>
**integrity.tag.reader** · MUST · rows — A reader picks the scheme a log needs before it checks anything, and refuses a log chained under a scheme it does not know rather than check it with the wrong one.

<a id="integrity.key.trusted"></a>
**integrity.key.trusted** · MUST · rows — `trusted`, on `verifyLog`, lists node keys, never a process's: the node's current key and, across a rotation, the earlier ones.

<a id="integrity.key.reader"></a>
**integrity.key.reader** · MUST · unobservable — A reader who holds a node's key and an exported log can say that node admitted every event and that none was changed; how the reader came to hold the key is settled outside the log.

<a id="integrity.limits.head"></a>
**integrity.limits.head** · MUST · unobservable — A reader who must know a log is whole holds its head's link from elsewhere.

## party

<a id="party.name-shown"></a>
**party.name-shown** · MUST · unobservable — A reader keeps a table of the names it shows: a name to show comes from that table, never from the wire.

<a id="party.reader.algorithm"></a>
**party.reader.algorithm** · MUST · rows — Each key's algorithm is one the reader knows, else it names the one it does not.

<a id="party.reader.principal"></a>
**party.reader.principal** · MUST · rows — The party id of the keys that signed is `principal`.

<a id="party.reader.to"></a>
**party.reader.to** · MUST · rows — `id.to` is the reader's own party id.

<a id="party.reader.until"></a>
**party.reader.until** · MUST · rows — `id.until` parses as a time and is not before the event's `at`.

<a id="party.reader.signatures"></a>
**party.reader.signatures** · MUST · rows — Every signature holds.

<a id="party.reader.child"></a>
**party.reader.child** · MUST · rows — A child carries no `sigs` ([run.sigs.kernel.child](../common/run.md#run.sigs.kernel.child)): check its root.

<a id="party.reader.one-request"></a>
**party.reader.one-request** · MUST · rows — One statement is one request whatever run carries it, so a reader counts request ids, not runs.

Why: a fork's copy carries the same `sigs`.

<a id="party.limits.retired-rows"></a>
**party.limits.retired-rows** · MUST · unobservable — A reader keeps the rows of retired ids.

Why: old logs were signed under them.

## run

<a id="run.sigs.reader"></a>
**run.sigs.reader** · MUST · rows — A reader checks `sigs` with its own function, over a statement it knows, and fails closed: it refuses a signature by a key whose algorithm it does not know, naming the algorithm, rather than skip it.

## value

<a id="value.ref.unknown-kept"></a>
**value.ref.unknown-kept** · MUST · rows — A reader that meets a scheme it does not know keeps the string as it is.

Example `values/refs.jsonl#another-scheme`:

```json
{
  "given": { "ref": "blob:x" },
  "answer": { "unread": true, "value": "blob:x" }
}
```

## view

<a id="view.order.keyed"></a>
**view.order.keyed** · MUST · rows — A keyed view (`steps`, `children`, `signals.observed`, and the `inputIds` and `intentIds` records) is a map: its keys carry no order, and no reader takes one from them.

Why: JavaScript, for one, lists keys that look like integers, `"2"` before `"10"` before `"b"`, ahead of the rest.

<a id="view.order.spawned"></a>
**view.order.spawned** · MUST · rows — A reader that needs the children in an order takes the order they were spawned, `spawnedSeq`, which `spawnOrder(children): ChildView[]` sorts by.

<a id="view.order.settled"></a>
**view.order.settled** · MUST · rows — A reader that needs the steps in the order they settled takes the order of `settledSeq`.
