# Every role: erase

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [erase.value-ref](#erasevalue-ref)
- [erase.record](#eraserecord)
- [erase.covers](#erasecovers)
- [erase.no-event-delete](#eraseno-event-delete)

## erase.value-ref

<a id="erase.value-ref"></a>
**erase.value-ref** · MUST · rows

Type: [`ValueRef`](../../EXPORTS.md), [`ValuePosition`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#value-ref-whole`:

```json
{
  "given": {
    "shape": "ValueRef",
    "value": { "seq": 1, "path": "/output/ref" }
  },
  "answer": "accepted"
}
```

## erase.record

<a id="erase.record.whole"></a>
**erase.record.whole** · MUST · rows — `values` absent covers every value at or before the record.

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

<a id="erase.record.bytes-only"></a>
**erase.record.bytes-only** · MUST · rows — A record naming only bytes is no whole-run erasure.

## erase.covers

<a id="erase.covers.position"></a>
**erase.covers.position** · MUST · rows — A position covers the spilled value there.

<a id="erase.covers.blob"></a>
**erase.covers.blob** · MUST · rows — A blob covers those bytes wherever the log lists them.

Why: Bytes are one blob wherever they are listed, so the record covering them covers them at every position.

## erase.no-event-delete

<a id="erase.no-event-delete"></a>
**erase.no-event-delete** · MUST · unobservable — There is no way to delete one event.
