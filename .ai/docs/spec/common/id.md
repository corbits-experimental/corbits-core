# Every role: id

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [id.principal](#idprincipal)
- [id.charset](#idcharset)
- [id.unique](#idunique)
- [id.types](#idtypes)
- [id.scope](#idscope)
- [id.executor-id](#idexecutor-id)
- [id.mint](#idmint)
- [id.type](#idtype)
- [id.schema](#idschema)
- [id.is-id](#idis-id)

## id.principal

<a id="id.principal.not-actor"></a>
**id.principal.not-actor** · MUST · rows — The envelope's `actor` is the executor that appended the event, never the principal.

## id.charset

<a id="id.charset"></a>
**id.charset** · MUST · rows — The protocol constrains only an id's character set: `[A-Za-z0-9_-]{1,128}`.

Example `parse/refused.jsonl#an-id-holding-a-space`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e 3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## id.unique

<a id="id.unique.minter"></a>
**id.unique.minter** · MUST · unchecked — Uniqueness is the responsibility of whoever mints the ids.

## id.types

<a id="id.types"></a>
**id.types** · MUST · unchecked — Each id type is exported as a schema and a type of the same name.

| Type                                      | Minted by                    | Meaning                                     |
| ----------------------------------------- | ---------------------------- | ------------------------------------------- |
| `RunId`                                   | the node that starts the run | one run                                     |
| `EventId`                                 | the executor (or the node)   | one event                                   |
| `IntentId`                                | the executor or the director | one intent; its outcome carries the same id |
| `ExecutorId`                              | the node's operator          | the actor on every event; a name            |
| `StepId`, `TimerId`, `SignalId`, `GateId` | the director or the executor | scoped to a run                             |
| `SidecarId`                               | the isolation adapter        | one sidecar                                 |
| `CredentialHandle`                        | the deployer                 | a secret by reference; never its value      |

## id.scope

<a id="id.scope"></a>
**id.scope** · MUST · rows — An id is opaque: unique in its scope, never parsed, and never derived from a name.

## id.executor-id

<a id="id.executor-id.name"></a>
**id.executor-id.name** · MUST · rows — An `ExecutorId` is a name and may hold `/`, which no id may.

Example `parse/valid.jsonl#an-executor-name-of-100-characters-holding-and-an-event-id`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 12,
    "id": "7-12",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": {
      "executorId": "lab/bench-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "lease": 7
    },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": "accepted"
}
```

## id.mint

<a id="id.mint.own"></a>
**id.mint.own** · MAY · unchecked — How a writer mints an id is its own.

<a id="id.mint.lease-seq"></a>
**id.mint.lease-seq** · MAY · rows — A writer with no random source may use `<lease>-<seq>`.

## id.type

<a id="id.type.string"></a>
**id.type.string** · MUST · unchecked — An id type is `string`, named for the reader.

## id.schema

<a id="id.schema.edges"></a>
**id.schema.edges** · MUST · rows — An id's schema checks the character set where an id enters the system (a parse, an append, a port's wire edge), so a plain string is passed and indexes a view as it stands.

Example `parse/refused.jsonl#an-id-holding-a-space`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e 3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## id.is-id

<a id="id.is-id"></a>
**id.is-id** · MUST · types

Type: [`isId`](../../EXPORTS.md)
