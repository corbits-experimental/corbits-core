# Every role: kind

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [kind.name](#kindname)
- [kind.event-union](#kindevent-union)
- [kind.class-kinds](#kindclass-kinds)
- [kind.new-event](#kindnew-event)
- [kind.decision-draft](#kinddecision-draft)
- [kind.schemas](#kindschemas)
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
**kind.event-union** · MUST · types

Type: [`Event`](../../EXPORTS.md), [`EventKind`](../../EXPORTS.md), [`DecisionEvent`](../../EXPORTS.md), [`IntentEvent`](../../EXPORTS.md), [`OutcomeEvent`](../../EXPORTS.md), [`InputEvent`](../../EXPORTS.md), [`isDecisionEvent`](../../EXPORTS.md)

Why: a kind's prefix names every other class.

## kind.class-kinds

<a id="kind.class-kinds"></a>
**kind.class-kinds** · MUST · types

Type: [`DecisionKind`](../../EXPORTS.md), [`InputKind`](../../EXPORTS.md), [`IntentKind`](../../EXPORTS.md), [`OutcomeKind`](../../EXPORTS.md), [`DecisionData`](../../EXPORTS.md), [`InputData`](../../EXPORTS.md)

## kind.new-event

<a id="kind.new-event"></a>
**kind.new-event** · MUST · types

Type: [`NewEvent`](../../EXPORTS.md)

## kind.decision-draft

<a id="kind.decision-draft"></a>
**kind.decision-draft** · MUST · types

Type: [`DecisionDraft`](../../EXPORTS.md)

## kind.schemas

<a id="kind.schemas"></a>
**kind.schemas** · MUST · types

Type: [`Event`](../../EXPORTS.md), [`NewEvent`](../../EXPORTS.md), [`NewInput`](../../EXPORTS.md)

## kind.parse

<a id="kind.parse.parsed"></a>
**kind.parse.parsed** · MUST · types

Type: [`Parsed`](../../EXPORTS.md)

Why: so no caller handles the schema library's own errors.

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
**kind.parse.issue** · MUST · ts — Each issue is a sentence a caller can show as it stands: it names the path of the value it refuses (`data.answer.content[0].source`), what it must be and what it was.

<a id="kind.parse.failure"></a>
**kind.parse.failure** · MUST · rows — Parsing returns `Parsed`; every other function that can refuse returns `{ ok: true,... } | { ok: false; error: Failure }`, as a driven op does. The stores' results are wire shapes with their own errors.

Example `parse/refused.jsonl#null`:

```json
{ "given": null, "answer": { "refused": { "code": "shape" } } }
```

## kind.schema

<a id="kind.schema.file"></a>
**kind.schema.file** · MUST · ts — `packages/protocol/schema/protocol.schema.json` is every exported schema as JSON Schema (draft 2020-12), the language-neutral form of these shapes.

Why: it is the language-neutral form of these shapes.

<a id="kind.schema.defs"></a>
**kind.schema.defs** · MUST · unchecked — The schema file's `$defs` are keyed by export name, and the driven ops by `PortOps.<port>.<op>.<issued|input|output|recorded>`.

<a id="kind.schema.layout"></a>
**kind.schema.layout** · MUST · ts — The schema file is laid out for code generators too: every id is the def `Id`, each event kind's payload is `Data.<kind>` (a module's, `ModuleData.<class>`).

Why: so code generators read the file too.

<a id="kind.schema.unions"></a>
**kind.schema.unions** · MUST · ts — In the schema file `Event` and `NewEvent` are each `oneOf` a union tagged by a constant `kind`, `<union>.kernel`, and the module wrappers, `<union>.module`.

<a id="kind.schema.generated"></a>
**kind.schema.generated** · MUST · ts — The schema file is generated from the package (`bun run schema`), and the package's tests fail while it is stale.

<a id="kind.schema.exact"></a>
**kind.schema.exact** · MUST · ts — Every shape is emitted exactly; none needs the generator's fallback for a construct JSON Schema cannot express.

<a id="kind.schema.patterns"></a>
**kind.schema.patterns** · MUST · ts — The schema file's patterns are in the subset of ECMA-262 patterns that RE2 also accepts: no lookaround, no backreference, no `\d`, `\s` or `\w`, and the escapes `\t`, `\n`, `\v`, `\f`, `\r` and those of a metacharacter only.

Why: so a validator built on RE2, Rust's `regex` or ECMAScript gives each the same verdict.

<a id="kind.schema.patterns.classes"></a>
**kind.schema.patterns.classes** · MUST · ts — In a pattern of the schema file a class is spelled out, a message id's whitespace as ECMAScript's `\s` lists it.

<a id="kind.schema.not-pattern"></a>
**kind.schema.not-pattern** · MUST · ts — A name a module may not take is a pattern beside `not: { pattern }`, and a length is `minLength` and `maxLength`, never a counting pattern.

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

<a id="kind.schema.json-schema-of"></a>
**kind.schema.json-schema-of** · MUST · types — `jsonSchemaOf(shape, { dialect?: null }?)` is a shape's JSON Schema as the file has it, for any shape built from the exported shapes (a module's among them); a construct JSON Schema cannot express throws.

Type: [`jsonSchemaOf`](../../EXPORTS.md)

## kind.payload-shapes

<a id="kind.payload-shapes"></a>
**kind.payload-shapes** · MUST · types

Type: [`ContentBlock`](../../EXPORTS.md), [`Turn`](../../EXPORTS.md), [`ResultContent`](../../EXPORTS.md), [`ToolCall`](../../EXPORTS.md), [`ToolResult`](../../EXPORTS.md), [`ToolDefinition`](../../EXPORTS.md), [`TokenUsage`](../../EXPORTS.md), [`StopReason`](../../EXPORTS.md), [`InferenceSourceRef`](../../EXPORTS.md), [`InferenceOptions`](../../EXPORTS.md), [`InboundMessage`](../../EXPORTS.md), [`OutboundMessage`](../../EXPORTS.md), [`Attachment`](../../EXPORTS.md), [`SendReceipt`](../../EXPORTS.md), [`Failure`](../../EXPORTS.md), [`GrantRef`](../../EXPORTS.md), [`SidecarSpec`](../../EXPORTS.md), [`GateAnswer`](../../EXPORTS.md), [`Trigger`](../../EXPORTS.md), [`IsoTime`](../../EXPORTS.md)
