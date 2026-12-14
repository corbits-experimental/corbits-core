# Every role: module

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [module.event](#moduleevent)
- [module.kind](#modulekind)
- [module.name](#modulename)
- [module.local-name](#modulelocal-name)
- [module.classify](#moduleclassify)
- [module.key](#modulekey)
- [module.declared](#moduledeclared)
- [module.class-rules](#moduleclass-rules)
- [module.validate](#modulevalidate)
- [module.wrapper](#modulewrapper)
- [module.state](#modulestate)
- [module.read](#moduleread)
- [module.fold](#modulefold)
- [module.promise](#modulepromise)
- [module.define](#moduledefine)
- [module.code-points](#modulecode-points)
- [module.value](#modulevalue)
- [module.handles](#modulehandles)
- [module.op-types](#moduleop-types)
- [module.schema](#moduleschema)

## module.event

<a id="module.event.generic"></a>
**module.event.generic** · MUST · types

Type: [`Event`](../../EXPORTS.md)

## module.kind

<a id="module.kind.grammar"></a>
**module.kind.grammar** · MUST · rows — A module's kind holds a colon between the module's name and its local name:

| class    | kind                    | data                                                                  |
| -------- | ----------------------- | --------------------------------------------------------------------- |
| decision | `<module>:<name>`       | `{ data: unknown }`                                                   |
| intent   | `intent.<module>:<op>`  | `{ intentId: IntentId; key?: string; input: unknown }`                |
| outcome  | `outcome.<module>:<op>` | `{ intentId: IntentId; result: PortResult<unknown> }`                 |
| input    | `input.<module>:<name>` | `{ inputId: string; principal?: string; sigs?: Sigs; data: unknown }` |

Example `parse/valid.jsonl#a-module-decision-its-module-name-holding-a-digit-and-a`:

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
    "kind": "audit-2:noted_1",
    "data": { "data": null }
  },
  "answer": "accepted"
}
```

<a id="module.kind.kernel-no-colon"></a>
**module.kind.kernel-no-colon** · MUST · unchecked — No kernel kind holds a colon.

## module.name

<a id="module.name.pattern"></a>
**module.name.pattern** · MUST · rows — A module's name matches `[a-z][a-z0-9-]*`.

Example `parse/refused.jsonl#a-module-s-name-matches-a-z-a-z0-9-a-kind-whose-module-name`:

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
    "kind": "Audit:noted",
    "data": { "data": 1 }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

<a id="module.name.reserved"></a>
**module.name.reserved** · MUST · rows — A module's name is not `intent`, `outcome` or `input`.

Example `parse/refused.jsonl#a-decision-kind-of-the-reserved-module-intent`:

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
    "kind": "intent:x",
    "data": { "data": 1 }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

## module.local-name

<a id="module.local-name.pattern"></a>
**module.local-name.pattern** · MUST · rows — A local name matches `[a-z][A-Za-z0-9_-]*`.

Example `parse/refused.jsonl#a-local-name-matches-a-z-a-za-z0-9-a-kind-whose-local-name`:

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
    "kind": "audit:Noted",
    "data": { "data": 1 }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

## module.classify

<a id="module.classify"></a>
**module.classify** · MUST · types

Type: [`classifyKind`](../../EXPORTS.md), [`KindOf`](../../EXPORTS.md)

<a id="module.classify.is-module"></a>
**module.classify.is-module** · MUST · types

Type: [`isModuleKind`](../../EXPORTS.md)

<a id="module.classify.awaits-input"></a>
**module.classify.awaits-input** · MUST · types

Type: [`awaitsInput`](../../EXPORTS.md)

## module.key

<a id="module.key.identity"></a>
**module.key.identity** · MUST · ts — An intent's `key` is the call's idempotency identity when the director gives one.

## module.declared

<a id="module.declared.director"></a>
**module.declared.director** · MUST · types

Type: [`Director`](../../EXPORTS.md)

<a id="module.declared.ref"></a>
**module.declared.ref** · MUST · types — The `director.resolved` before a director's first decision declares each of its modules.

Type: [`ModuleRef`](../../EXPORTS.md)

## module.class-rules

<a id="module.class-rules"></a>
**module.class-rules** · MUST · rows — Intents, outcomes and inputs of a module follow their class's rules (an outcome answers an intent in flight, an input's id is unique and in its partition).

## module.validate

<a id="module.validate.log-only"></a>
**module.validate.log-only** · MUST · rows — Judging a module's events does not need the module: `validateTransition` reads only the log.

## module.wrapper

<a id="module.wrapper.checked"></a>
**module.wrapper.checked** · MUST · rows — Stores and `parseEvent` check a module event's envelope, its kind's grammar and its class's wrapper ([module.kind.grammar](#module.kind.grammar)), never the payload.

Example `parse/valid.jsonl#a-audit-noted`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-workflow",
    "seq": 5,
    "id": "run-workflow-x5",
    "at": "2026-11-24T10:00:04.000Z",
    "causationId": "run-workflow-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "audit:noted",
    "data": { "data": { "by": "ops" } }
  },
  "answer": "accepted"
}
```

<a id="module.wrapper.closed"></a>
**module.wrapper.closed** · MUST · rows — Each wrapper is closed but for its one slot (`data`, `input` or `output`), which takes anything and which the kernel never reads.

Example `parse/refused.jsonl#a-module-s-decision-holding-a-key-beside-data`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-workflow",
    "seq": 5,
    "id": "run-workflow-x5",
    "at": "2026-11-24T10:00:04.000Z",
    "causationId": "run-workflow-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "audit:noted",
    "data": { "data": { "by": "ops" }, "extra": 1 }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## module.state

<a id="module.state.own"></a>
**module.state.own** · MUST · rows — A module's state is folded beside the kernel's, by its own reducer, over its own events only, and is not part of the kernel's views.

<a id="module.state.exact"></a>
**module.state.exact** · MUST · rows — A held module that does not read every version the log declares of it folds none of its events: its state is exact or absent, never partial.

Why: a module's state is exact or absent, never partial.

<a id="module.state.absent-value"></a>
**module.state.absent-value** · MUST · unchecked — Nor does a held module fold an event whose value is absent: its state stays as it was before that event, and its reducer is never handed an event without its value.

## module.read

<a id="module.read.signature"></a>
**module.read.signature** · MUST · types — `readRun` reads a log as someone holding `modules`; each held module's state is beside the kernel's: its handle's `read(state)` returns it.

Type: [`readRun`](../../EXPORTS.md), [`RunRead`](../../EXPORTS.md)

<a id="module.read.unknown"></a>
**module.read.unknown** · MUST · rows — `unknown` lists every `{ name, version }` the log declares, on any `director.resolved`, that no held module reads.

<a id="module.read.refused"></a>
**module.read.refused** · MUST · rows

| key      | when                                                                                | answer                                       | message                                                                            | example                                                             |
| -------- | ----------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `format` | `readRun` meets an event of a format it does not know                               | `{ ok: false; error }`, `unsupported-format` |                                                                                    | `reads/read-run.jsonl#a-log-of-a-newer-format`                      |
| `kind`   | `readRun` meets an event whose kind is neither the kernel's nor a declared module's | `{ ok: false; error }`, `unknown-kind`       | `seq <n>: <kind> is neither a kernel kind nor a kind of a module the run declares` | `modules/read.jsonl#a-kind-of-no-declared-module-is-a-read-refusal` |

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

<a id="module.read.absent"></a>
**module.read.absent** · MUST · ts — `absent` lists every value the events' `blobs` name that they do not hold ([reading.through](../roles/node.md#reading.through)).

## module.fold

<a id="module.fold"></a>
**module.fold** · MUST · unchecked — `moduleFold(modules)` is the projection `readRun` folds with.

## module.promise

<a id="module.promise.no-code"></a>
**module.promise.no-code** · MUST · rows — The kernel's fold (`runState`), `validateTransition`, `parseEvent` and every store run no module code.

Why: a log stays readable, checkable and verifiable by anyone, whatever modules it used.

## module.define

<a id="module.define.signature"></a>
**module.define.signature** · MUST · types

Type: [`defineModule`](../../EXPORTS.md), [`ModuleSpec`](../../EXPORTS.md)

<a id="module.define.shapes"></a>
**module.define.shapes** · MUST · ts — Shapes are schemas (arktype types, so each converts to JSON Schema); an op is `{ input; output; idempotent? }`.

<a id="module.define.version"></a>
**module.define.version** · MUST · ts — `version` is a positive integer, default 1, that names the module's shapes and their meaning exactly.

Why: a version names the module's shapes and their meaning exactly: a module folds nothing written under a version it does not read ([module.state.exact](#module.state.exact)).

<a id="module.define.reads"></a>
**module.define.reads** · MUST · ts — `reads` is the older versions the module's reducer folds, each a positive integer below `version`, or `defineModule` throws.

<a id="module.define.idempotent"></a>
**module.define.idempotent** · MUST · ts — `idempotent` defaults to false.

<a id="module.define.state-default"></a>
**module.define.state-default** · MUST · rows — `state` defaults to a list per event, op (its results) and input, in log order.

<a id="module.define.throws"></a>
**module.define.throws** · MUST · ts

| key          | when                                                                                               | answer |
| ------------ | -------------------------------------------------------------------------------------------------- | ------ |
| `name-twice` | `defineModule` is given a name used twice across events, ops and inputs                            | throws |
| `no-schema`  | `defineModule` is given a shape with no JSON Schema                                                | throws |
| `default`    | `defineModule` is given a shape with a default                                                     | throws |
| `length`     | `defineModule` is given a shape with arktype's own bound on a string's length other than non-empty | throws |

Why: So a module's shapes mean to a reader holding only their schemas what they mean here.
Why (`default`): the schema cannot fill one in.
Why (`length`): it counts UTF-16 units, JSON Schema code points.

## module.code-points

<a id="module.code-points"></a>
**module.code-points** · MUST · ts — A module bounds a length with `codePoints(min, max)`, the shape the protocol bounds its own lengths with: it counts code points and is published as `minLength` and `maxLength`, so its check and its schema agree.

Why: `codePoints` is the shape the protocol bounds its own lengths with.

## module.value

<a id="module.value.object-not-array"></a>
**module.value.object-not-array** · MUST · ts — A module's value is checked by its shape with every object in it refusing an array, as the shape's JSON Schema does (`type: "object"`), so an array never passes for an object.

## module.handles

<a id="module.handles"></a>
**module.handles** · MUST · ts — What `defineModule` returns is the `Module` and its typed handles: `events.<e>.append(data)`, `ops.<o>.issue(input, intentId?)`, `read(state)`, and `adapter({ <op>: fn })`, a `ModuleAdapter<name>` branded with the module's name.

<a id="module.handles.op-read"></a>
**module.handles.op-read** · MUST · ts — `ops.<o>.outcome(cause)` returns the op's result and `.issued(cause)` what it was called with, when the cause is its outcome.

<a id="module.handles.input"></a>
**module.handles.input** · MUST · ts — `inputs.<i>(data, { id, principal?, sigs? })` builds the `NewInput`, its id `<module>:<id>`.

<a id="module.handles.input-id"></a>
**module.handles.input-id** · MUST · ts — `id` is required, the input's identity at its source, such as a provider's event id; building an input without it does not compile and throws.

Why: `id` is the input's identity at its source, such as a provider's event id, so the same event pushed twice is appended once ([input.id.dedup](../roles/executor.md#input.id.dedup)).

<a id="module.handles.input-read"></a>
**module.handles.input-read** · MUST · ts — `inputs.<i>.read(cause)` returns the input as the run took it, `Received<T> = { name; inputId; principal?; data: T; seq }`.

## module.op-types

<a id="module.op-types"></a>
**module.op-types** · MUST · types

Type: [`OpInput`](../../EXPORTS.md), [`OpOutput`](../../EXPORTS.md)

## module.schema

<a id="module.schema"></a>
**module.schema** · MUST · ts — `moduleSchema(module): ModuleSchema` gives a module's shapes as data, for a reader in another language: `{ name; version; reads?; events: { <e>: JSONSchema }; ops: { <o>: { input: JSONSchema; output: JSONSchema } }; inputs: { <i>: JSONSchema } }`, each a draft 2020-12 JSON Schema as the shape emits it.
