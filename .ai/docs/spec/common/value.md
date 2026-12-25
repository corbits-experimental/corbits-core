# Every role: value

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [value.ref](#valueref)
- [value.positions](#valuepositions)
- [value.size](#valuesize)
- [value.too-large](#valuetoo-large)

## value.ref

<a id="value.ref.inline"></a>
**value.ref.inline** · MUST · rows — Values travel inline, as `text:<string>` for prose and `json:<JSON>` for anything structured.

Type: [`textRef`](../../EXPORTS.md), [`jsonRef`](../../EXPORTS.md)

Example `values/refs-made.jsonl#text`:

```json
{ "given": { "text": "a \"b\"\nc" }, "answer": { "ref": "text:a \"b\"\nc" } }
```

<a id="value.ref.read"></a>
**value.ref.read** · MUST · rows — `readRef(ref)` returns `Parsed<unknown>`, refusing any other scheme than `text:` and `json:`.

Example `values/refs.jsonl#a-text-ref`:

```json
{ "given": { "ref": "text:hi" }, "answer": { "read": "hi", "value": "hi" } }
```

<a id="value.ref.value"></a>
**value.ref.value** · MUST · rows — `refValue(ref?: { ref: string }): unknown` is the value for a read site that only wants it: `undefined` for no ref, the value of a `text:` or `json:` ref, and the ref string itself for one `readRef` refuses.

Example `values/refs.jsonl#a-text-ref`:

```json
{ "given": { "ref": "text:hi" }, "answer": { "read": "hi", "value": "hi" } }
```

<a id="value.ref.new-scheme"></a>
**value.ref.new-scheme** · MUST · unobservable — A new scheme is a new prefix and a minor version.

<a id="value.ref.opaque"></a>
**value.ref.opaque** · MUST · rows — The log carries a ref as an opaque string: the format takes any, nothing in the kernel reads one.

Example `parse/valid.jsonl#a-run-completed-whose-output-s-ref-is-of-a-scheme-no-reader`:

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
    "data": { "output": { "ref": "vault:receipt-17" } }
  },
  "answer": "accepted"
}
```

## value.positions

<a id="value.positions"></a>
**value.positions** · MUST · rows — A kernel event carries values the kernel never reads: its payloads, the positions erasure removes. Each kind has fixed positions, as JSON Pointers into `data`, which are data too (`conformance/erasure/positions.jsonl`, a row per kind):

| kind                                          | payload positions                                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `run.started`                                 | `/trigger/payload`; for a `parent` trigger, `/trigger/payload/input/ref` only                            |
| `run.completed`, `step.completed`             | `/output/ref`                                                                                            |
| `run.failed`, `step.failed`                   | `/error/message`                                                                                         |
| `step.started`, `child.spawned`               | `/input/ref`                                                                                             |
| `child.cancelRequested`                       | `/input/data`, a module's slot                                                                           |
| `gate.opened`                                 | `/request`, `/call/arguments`                                                                            |
| `turn.appended`                               | `/turn/content`                                                                                          |
| `turn.compacted`                              | `/summary`                                                                                               |
| `message.sent`                                | `/message/content`, `/message/payload`, `/message/attachments`                                           |
| `intent.inference.complete`                   | `/input/turns`                                                                                           |
| `intent.tools.run`, `intent.isolation.call`   | `/input/call/arguments`                                                                                  |
| `intent.access.decide`                        | `/input/context`                                                                                         |
| `intent.messaging.send`                       | `/input/message/content`, `/input/message/payload`, `/input/message/attachments`                         |
| every outcome, a kernel port's or a module's  | `/result/error/message`, beside its own                                                                  |
| `outcome.inference.complete`                  | `/result/output/turn/content`                                                                            |
| `outcome.tools.run`, `outcome.isolation.call` | `/result/output/result/content`, `/result/output/result/detail`, `/result/output/result/pending/request` |
| `outcome.access.decide`                       | `/result/output/request`                                                                                 |
| `input.message`                               | `/message/content`, `/message/payload`, `/message/attachments`                                           |
| `input.signal`                                | `/payload`                                                                                               |
| `input.childEnded`                            | `/end/output/ref`, `/end/error/message`                                                                  |
| `input.answer`                                | `/answer/content`                                                                                        |
| `input.refused`                               | `/message`                                                                                               |
| a module's decision, intent, outcome, input   | `/data`, `/input`, `/result/output`, `/data`: the module's slot, whole                                   |

Example `erasure/positions.jsonl#run-started-carries-its-values-at-trigger-payload`:

```json
{
  "given": { "kind": "run.started", "data": {} },
  "answer": ["/trigger/payload"]
}
```

<a id="value.positions.failure-message"></a>
**value.positions.failure-message** · MUST · rows — A failure's `message` is a value wherever a failure is stored; its `code` and `rule` are structure.

Example `erasure/positions.jsonl#run-failed-carries-its-values-at-error-message-a-failure-s`:

```json
{ "given": { "kind": "run.failed", "data": {} }, "answer": ["/error/message"] }
```

Why: a failure's `message` may quote what it failed on.

<a id="value.positions.child-links"></a>
**value.positions.child-links** · MUST · rows — A child's trigger and a child's end keep the links the kernel reads (`parentOf`, `childRunId`, `ChildEnd.status`) in the log.

Example `erasure/positions.jsonl#input-childended-carries-its-values-at-end-output-ref-end`:

```json
{
  "given": { "kind": "input.childEnded", "data": {} },
  "answer": ["/end/output/ref", "/end/error/message"]
}
```

<a id="value.positions.sigs"></a>
**value.positions.sigs** · MUST · rows — `sigs` is in no position: it is never spilled, and erasing a run leaves it.

Example `erasure/positions.jsonl#a-starts-sigs-are-no-position`:

```json
{
  "given": {
    "kind": "run.started",
    "data": {
      "directorRef": "p",
      "trigger": { "type": "manual", "payload": 1 },
      "sigs": [{ "key": "ed25519-k", "sig": "s" }]
    }
  },
  "answer": ["/trigger/payload"]
}
```

<a id="value.positions.module-slot"></a>
**value.positions.module-slot** · MUST · rows — A module's slot is spilled whole, as opaque bytes: the kernel never reads into it.

Example `erasure/positions.jsonl#a-module-s-decision-is-one-value-its-slot-is-spilled-whole`:

```json
{ "given": { "kind": "notes:noted", "data": {} }, "answer": ["/data"] }
```

## value.size

<a id="value.size.jcs"></a>
**value.size.jcs** · MUST · rows — Every size the protocol counts, of an event, a payload or a blob's value, is the number of UTF-8 bytes of the value's JCS, its canonical JSON (RFC 8785).

Example `blobs/sizes.jsonl#a-non-ascii-letter-is-its-utf-8-bytes`:

```json
{
  "given": { "raw": "\"é\"" },
  "answer": { "jcs": "\"é\"", "bytes": 4, "spills": false }
}
```

Why: So two implementations count one value alike, whatever whitespace or escapes it arrived with.

<a id="value.size.jcs.keys"></a>
**value.size.jcs.keys** · MUST · rows — JCS has keys sorted by their UTF-16 code units and no space.

Example `blobs/sizes.jsonl#an-object-s-keys-are-sorted-by-their-utf-16-code-units-and`:

```json
{
  "given": {
    "raw": "{\"b\":1,\"a\":[true,null],\"é\":{},\"\\ud83d\\ude00\":0,\"\\uff61\":0}"
  },
  "answer": {
    "jcs": "{\"a\":[true,null],\"b\":1,\"é\":{},\"😀\":0,\"｡\":0}",
    "bytes": 48,
    "spills": false
  }
}
```

<a id="value.size.jcs.numbers"></a>
**value.size.jcs.numbers** · MUST · rows — JCS has numbers written as ECMAScript writes them (`1.0` as `1`, `1e21` as `1e+21`, `-0` as `0`).

Example `blobs/sizes.jsonl#a-number-is-written-as-ecmascript-writes-it-0-1-is-written`:

```json
{
  "given": { "raw": "0.1" },
  "answer": { "jcs": "0.1", "bytes": 3, "spills": false }
}
```

<a id="value.size.jcs.strings"></a>
**value.size.jcs.strings** · MUST · rows — JCS has strings with only `"`, `\` and the control characters escaped (`\u001f` in lower-case hex; `"\u0041"` is `"A"`).

Example `blobs/sizes.jsonl#an-escaped-letter-is-the-letter`:

```json
{
  "given": { "raw": "\"\\u0041\"" },
  "answer": { "jcs": "\"A\"", "bytes": 3, "spills": false }
}
```

## value.too-large

<a id="value.too-large"></a>
**value.too-large** · MUST · rows — `tooLarge(event, over?, room?)` says why an event would be over `MAX_EVENT_BYTES` as stored, `undefined` when it is not: with a blob store (`over` given), once its payloads over `over` are spilled.

Example `values/too-large.jsonl#at-the-limit`:

```json
{
  "given": {
    "event": {
      "v": 1,
      "runId": "r",
      "id": "e",
      "at": "2026-11-24T10:00:00.000Z",
      "actor": { "executorId": "x", "lease": 1 },
      "kind": "input.message",
      "data": { "inputId": "i", "message": { "content": "" } }
    },
    "pad": { "path": "/data/message/content", "chars": 261976 }
  },
  "answer": "fits"
}
```
