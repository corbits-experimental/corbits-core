# Every role: kind

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [kind.name](#kindname)
- [kind.event-union](#kindevent-union)
- [kind.new-event](#kindnew-event)
- [kind.parse](#kindparse)
- [kind.schema](#kindschema)
- [kind.payload-shapes](#kindpayload-shapes)

## kind.name

<a id="kind.name"></a>
**kind.name** · MUST · rows — `kind` is the name in the tables below, verbatim: most are `<class>.<name>`, and `checkpoint` has no prefix.

Example `parse/refused.jsonl#an-unknown-op-of-a-kernel-port`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "intent.tools.fly",
    "data": { "intentId": "i", "input": {} }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

## kind.event-union

<a id="kind.event-union"></a>
**kind.event-union** · MUST · rows

Type: [`Event`](../../EXPORTS.md), [`EventKind`](../../EXPORTS.md), [`DecisionEvent`](../../EXPORTS.md), [`IntentEvent`](../../EXPORTS.md), [`OutcomeEvent`](../../EXPORTS.md), [`InputEvent`](../../EXPORTS.md), [`isDecisionEvent`](../../EXPORTS.md)

Example `parse/kinds.jsonl#cancel-propagated`:

```json
{
  "given": { "kind": "cancel.propagated" },
  "answer": { "type": "kernel", "class": "decision" }
}
```

Why: a kind's prefix names every other class.

## kind.new-event

<a id="kind.new-event"></a>
**kind.new-event** · MUST · rows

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

## kind.parse

<a id="kind.parse.functions"></a>
**kind.parse.functions** · MUST · rows — `parseEvent(value)` checks an `Event`, `parseNewInput(value)` a `NewInput`, and `parse(schema, value)` any value against one of the exported schemas (`NewEvent`, `Turn`, `ToolResult`, the id types and the rest), typed as that schema's type.

Example `parse/refused.jsonl#an-event-without-its-seq`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "id": "run-answer-e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "publisher",
      "trigger": {
        "type": "message",
        "payload": { "text": "Publish the tides post." }
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="kind.parse.issue"></a>
**kind.parse.issue** · MUST · rows — Each issue is a sentence a caller can show as it stands: it names the path of the value it refuses, what it must be and what it was, in the implementation's own words.

Example `parse/issues.jsonl#a-number-for-a-string`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "seq": 1,
    "id": "e",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "x", "lease": 1 },
    "kind": "checkpoint",
    "data": { "message": 3 }
  },
  "answer": [{ "$text": ["data.message", "string", "number"] }]
}
```

<a id="kind.parse.issue.path"></a>
**kind.parse.issue.path** · MUST · rows — An issue's path is the keys from the event down joined by `.`, an item of a list by its index in brackets: `data.answer.content[0].source`.

Example `parse/issues.jsonl#in-the-envelope`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "seq": 1,
    "id": "e",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "x", "lease": 0 },
    "kind": "checkpoint",
    "data": { "message": "m" }
  },
  "answer": [{ "$text": ["actor.lease", "1", "0"] }]
}
```

<a id="kind.parse.failure"></a>
**kind.parse.failure** · MUST · rows — Parsing returns `Parsed`; every other function that can refuse returns `{ ok: true,... } | { ok: false; error: Failure }`, as a driven op does. The stores' results are wire shapes with their own errors.

Example `parse/refused.jsonl#null`:

```json
{ "given": null, "answer": { "refused": { "code": "shape" } } }
```

## kind.schema

<a id="kind.schema.code-points"></a>
**kind.schema.code-points** · MUST · rows — Every length the protocol states, a principal id's or a label's, counts Unicode code points, as JSON Schema does; the package counts them so too.

<a id="kind.schema.same-verdict"></a>
**kind.schema.same-verdict** · MUST · rows — A value gets the same verdict from a shape's check and from its JSON Schema: a shape of an object refuses an array even when none of its keys is required, as `type: "object"` does.

Example `parse/shapes.jsonl#list-runs-request-of-an-empty-object`:

```json
{ "given": { "shape": "ListRunsRequest", "value": {} }, "answer": "accepted" }
```

<a id="kind.schema.closed"></a>
**kind.schema.closed** · MUST · rows — Every shape is closed: a key it does not declare is refused, as its JSON Schema's `additionalProperties: false` says.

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

## kind.payload-shapes

<a id="kind.payload-shapes"></a>
**kind.payload-shapes** · MUST · rows

Type: [`ContentBlock`](../../EXPORTS.md), [`Turn`](../../EXPORTS.md), [`ResultContent`](../../EXPORTS.md), [`ToolCall`](../../EXPORTS.md), [`ToolResult`](../../EXPORTS.md), [`ToolDefinition`](../../EXPORTS.md), [`TokenUsage`](../../EXPORTS.md), [`StopReason`](../../EXPORTS.md), [`InferenceSourceRef`](../../EXPORTS.md), [`InferenceOptions`](../../EXPORTS.md), [`InboundMessage`](../../EXPORTS.md), [`OutboundMessage`](../../EXPORTS.md), [`Attachment`](../../EXPORTS.md), [`SendReceipt`](../../EXPORTS.md), [`Failure`](../../EXPORTS.md), [`GrantRef`](../../EXPORTS.md), [`SidecarSpec`](../../EXPORTS.md), [`GateAnswer`](../../EXPORTS.md), [`Trigger`](../../EXPORTS.md), [`IsoTime`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#content-block-whole`:

```json
{
  "given": {
    "shape": "ContentBlock",
    "value": {
      "type": "tool_call",
      "id": "c",
      "name": "t",
      "arguments": { "a": 1 },
      "signature": "s"
    }
  },
  "answer": "accepted"
}
```
