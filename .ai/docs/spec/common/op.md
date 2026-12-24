# Every role: op

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [op.operations](#opoperations)
- [op.kind](#opkind)
- [op.call](#opcall)
- [op.answer](#opanswer)
- [op.claim](#opclaim)
- [op.start-request](#opstart-request)
- [op.started](#opstarted)
- [op.cancel-request](#opcancel-request)
- [op.erase-request](#operase-request)
- [op.runs-page](#opruns-page)
- [op.served-state](#opserved-state)
- [op.problem](#opproblem)

## op.operations

<a id="op.operations"></a>
**op.operations** · MUST · rows — Each operation of the log store, the lease, the inbox, the blob store and of `work` has one caller, `OPERATIONS` says which and how it is carried, and `conformance/ports/operations.jsonl` publishes it, one row `{ operation, caller: "executor" | "node", kind: "unary" | "held" | "bytes-in" | "bytes-out" }` each.

## op.kind

<a id="op.kind.held"></a>
**op.kind.held** · MAY · unchecked — A `held` call may wait for its answer.

## op.call

<a id="op.call"></a>
**op.call** · MUST · rows — A call names its operation, carries its request encoded by a codec and the caller's token, and travels by a transport.

Example `transport/frames.jsonl#a-call`:

```json
{
  "given": {
    "hex": "01000000010e6c6f672d73746f72652e68656164106170706c69636174696f6e2f6a736f6e000265787b2272756e4964223a227231227d"
  },
  "answer": {
    "type": "call",
    "id": 1,
    "operation": "log-store.head",
    "mediaType": "application/json",
    "token": "ex",
    "body": "7b2272756e4964223a227231227d"
  }
}
```

## op.answer

<a id="op.answer"></a>
**op.answer** · MUST · rows — A call's answer is a status, the HTTP one whatever carried it, and, but for a status that answers no value, a value in the call's codec.

Example `transport/frames.jsonl#an-answer-with-a-body`:

```json
{
  "given": { "hex": "020000000100c8106170706c69636174696f6e2f6a736f6e33" },
  "answer": {
    "type": "answer",
    "id": 1,
    "status": 200,
    "mediaType": "application/json",
    "body": "33"
  }
}
```

## op.claim

<a id="op.claim.request"></a>
**op.claim.request** · MUST · rows — Each object in a `ClaimRequest` is closed, and a `DirectorId`'s `ref` and `hash` are both non-empty.

Type: [`ClaimRequest`](../../EXPORTS.md), [`DirectorId`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#claim-request-whole`:

```json
{
  "given": {
    "shape": "ClaimRequest",
    "value": {
      "format": 1,
      "max": 0,
      "waitMs": 0,
      "directors": [{ "ref": "p", "hash": "h" }],
      "previous": [{ "ref": "p", "hash": "g" }]
    }
  },
  "answer": "accepted"
}
```

## op.start-request

<a id="op.start-request"></a>
**op.start-request** · MUST · rows

Type: [`StartRequest`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#start-request-whole`:

```json
{
  "given": {
    "shape": "StartRequest",
    "value": {
      "directorRef": "p",
      "trigger": { "type": "manual", "payload": 1 },
      "directorHash": "h",
      "labels": { "team": "a" },
      "pool": "g",
      "principal": "u",
      "runId": "r",
      "scheduleToStartMs": 1,
      "sigs": [{ "key": "ed25519-k", "sig": "s" }]
    }
  },
  "answer": "accepted"
}
```

## op.started

<a id="op.started"></a>
**op.started** · MUST · rows

Type: [`Started`](../../EXPORTS.md)

## op.cancel-request

<a id="op.cancel-request"></a>
**op.cancel-request** · MUST · rows — `CancelRequest = { reason: string; principal?: string; sigs?: Sigs }` (`reason` non-empty; closed: any other key is refused, not dropped).

## op.erase-request

<a id="op.erase-request"></a>
**op.erase-request** · MUST · rows

Type: [`EraseRequest`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#erase-request-whole`:

```json
{
  "given": {
    "shape": "EraseRequest",
    "value": {
      "values": [
        {
          "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        },
        { "seq": 1, "path": "/a" }
      ]
    }
  },
  "answer": "accepted"
}
```

## op.runs-page

<a id="op.runs-page"></a>
**op.runs-page** · MUST · rows

Type: [`RunsPage`](../../EXPORTS.md), [`RunRow`](../../EXPORTS.md)

## op.served-state

<a id="op.served-state"></a>
**op.served-state** · MUST · rows

Type: [`ServedState`](../../EXPORTS.md)

## op.problem

<a id="op.problem"></a>
**op.problem** · MUST · rows

Type: [`Problem`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#problem-whole`:

```json
{
  "given": {
    "shape": "Problem",
    "value": { "error": "not found", "detail": "d" }
  },
  "answer": "accepted"
}
```
