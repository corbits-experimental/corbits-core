# Every role: run

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [run.kinds](#runkinds)
- [run.resolved](#runresolved)
- [run.stop](#runstop)
- [run.principal](#runprincipal)
- [run.labels](#runlabels)
- [run.director-hash](#rundirector-hash)
- [run.pool](#runpool)
- [run.unserved](#rununserved)
- [run.sigs](#runsigs)
- [run.trigger](#runtrigger)
- [run.director-ref](#rundirector-ref)
- [run.failure](#runfailure)

## run.kinds

<a id="run.kinds"></a>
**run.kinds** · MUST · rows — The decisions of a run's lifecycle, each kind with its data:

| kind                | data                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run.started`       | `{ directorRef: Name; trigger: Trigger; directorHash?: string; principal?: string; sigs?: Sigs; labels?: Labels; pool?: Name; scheduleToStartMs?: integer }` |
| `director.resolved` | `{ directorRef: Name; directorHash: string; modules?: ModuleRef[] }`                                                                                         |
| `run.completed`     | `{ output?: { ref: string } }`                                                                                                                               |
| `run.failed`        | `{ error: Failure }`                                                                                                                                         |
| `run.cancelled`     | `{}`                                                                                                                                                         |
| `cancel.propagated` | `{ stepId; by?: StepId }`                                                                                                                                    |

Example `parse/refused.jsonl#an-array-for-an-object`:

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
    "kind": "run.completed",
    "data": []
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## run.resolved

<a id="run.resolved.modules"></a>
**run.resolved.modules** · MUST · rows — `modules` declares the modules the director carries; it is left out when there are none.

Example `parse/valid.jsonl#a-director-resolved`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 2,
    "id": "run-answer-e2",
    "at": "2026-11-24T10:00:01.000Z",
    "causationId": "run-answer-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "director.resolved",
    "data": {
      "directorRef": "publisher",
      "directorHash": "sha256-agent-publisher"
    }
  },
  "answer": "accepted"
}
```

## run.stop

<a id="run.stop.effect"></a>
**run.stop.effect** · MUST · rows — `cancel.propagated` stops a step the log holds that has not settled; its phase becomes `cancelled`, and one for any other step is not a legal transition ([transition.stop-live-step](transition.md#transition.stop-live-step)).

<a id="run.stop.by-cancel"></a>
**run.stop.by-cancel** · MUST · rows — Without `by`, an `input.cancel` stopped the step.

<a id="run.stop.by-racer"></a>
**run.stop.by-racer** · MUST · rows — With `by`, the step was let go because `by` settled first, completed or failed: another racer of the same step (a workflow's `race`), or the step a durable function was last handed ([durable.let-go](../roles/durable.md#durable.let-go)).

<a id="run.stop.by-racer.goes-on"></a>
**run.stop.by-racer.goes-on** · MUST · rows — A step stopped with `by` needs no cancellation request; the run goes on.

## run.principal

<a id="run.principal.id"></a>
**run.principal.id** · MUST · rows — Wherever the format or the wire types a `principal` (`run.started`, the inputs, `GateAnswer`, a module's input, `StartRequest`, `CancelRequest`), it is a principal id: 1 to 256 characters (code points), opaque to Core, an id, never a key.

Example `parse/refused.jsonl#an-empty-principal`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "run.started",
    "data": {
      "directorRef": "x",
      "trigger": { "type": "manual", "payload": null },
      "principal": ""
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="run.principal.decides-nothing"></a>
**run.principal.decides-nothing** · MUST · unobservable — `principal` and `labels` change nothing that is decided.

## run.labels

<a id="run.labels.shape"></a>
**run.labels.shape** · MUST · rows — `labels` say what the run is for: `Labels` is up to 16 names of 1 to 64 letters, digits, `.`, `_` or `-`, each to a value of 1 to 256 characters, as a starter gives them.

Example `parse/refused.jsonl#an-empty-label-value`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "run.started",
    "data": {
      "directorRef": "x",
      "trigger": { "type": "manual", "payload": null },
      "labels": { "team": "" }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="run.labels.at-most-17"></a>
**run.labels.at-most-17** · MUST · rows — An event's labels are at most 17.

## run.director-hash

<a id="run.director-hash.request"></a>
**run.director-hash.request** · MUST · rows — `directorHash` is the hash of the director the run is to start under, when its starter named one (a canary, one side of a comparison).

Example `parse/valid.jsonl#a-run-started`:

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
      }
    }
  },
  "answer": "accepted"
}
```

<a id="run.director-hash.resolved"></a>
**run.director-hash.resolved** · MUST · rows — `directorHash` is a request, resolved by [director-version.pick](../reference/protocol.md#director-version.pick); what decides is recorded by `director.resolved`.

## run.pool

<a id="run.pool.name"></a>
**run.pool.name** · MUST · rows — `pool` is where the run runs: a name an operator gives a set of executors (a GPU fleet, a region, a tenant's machines).

Example `parse/refused.jsonl#a-run-started-s-pool-holding-uppercase`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "report",
      "trigger": { "type": "manual", "payload": null },
      "pool": "Lab"
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="run.pool.decides-nothing"></a>
**run.pool.decides-nothing** · MUST · unobservable — Like `principal`, `pool` changes nothing that is decided.

## run.unserved

<a id="run.unserved.bound"></a>
**run.unserved.bound** · MUST · rows — `scheduleToStartMs`, an integer of at least 1, bounds every wait of the run's work for an executor.

Example `parse/refused.jsonl#a-scheduletostartms-of-zero-the-bound-on-a-run-s-wait-for-an`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "report",
      "trigger": { "type": "manual", "payload": {} },
      "scheduleToStartMs": 0
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## run.sigs

<a id="run.sigs.shape"></a>
**run.sigs.shape** · MUST · rows — Wherever the format carries a `principal`, it may carry `sigs` beside it: what that `principal` signed, `Sigs = Proof[]`, 1 to 8 of the closed `{ key, sig }` of an integrity proof.

Example `parse/refused.jsonl#run-started-with-no-signatures`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "id": "e1",
    "at": "2026-12-10T10:00:00.000Z",
    "actor": { "executorId": "x", "lease": 1 },
    "seq": 1,
    "kind": "run.started",
    "data": {
      "directorRef": "d",
      "trigger": { "type": "manual", "payload": { "order": "bolts" } },
      "sigs": []
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="run.sigs.statement"></a>
**run.sigs.statement** · MUST · unobservable — Each of `sigs` is a signature by one key over a statement the event's own short fields make, never its payload and never its run id.

<a id="run.sigs.kernel.unread"></a>
**run.sigs.kernel.unread** · MUST · rows — No integrity scheme and not `verifyLog` reads `sigs`.

<a id="run.sigs.kernel.no-view"></a>
**run.sigs.kernel.no-view** · MUST · rows — No view carries `sigs`, and nothing is handed it but the event.

<a id="run.sigs.kernel.child"></a>
**run.sigs.kernel.child** · MUST · rows — A child's `run.started` never has `sigs` (a node copies `principal` and `labels` only).

<a id="run.sigs.kernel.port-call"></a>
**run.sigs.kernel.port-call** · MUST · rows — A port call is not told `sigs`.

<a id="run.sigs.kernel.views"></a>
**run.sigs.kernel.views** · MUST · rows — `cancelRequested` and `answers` and the `signals` view leave `sigs` out.

Why: their presence proves nothing: a reader that checks them reads the event.

## run.trigger

<a id="run.trigger"></a>
**run.trigger** · MUST · rows

Type: [`Trigger`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#trigger-whole`:

```json
{
  "given": {
    "shape": "Trigger",
    "value": { "type": "manual", "payload": { "a": 1 } }
  },
  "answer": "accepted"
}
```

<a id="run.trigger.type"></a>
**run.trigger.type** · MUST · rows — A trigger's `type` is never empty.

Example `parse/refused.jsonl#a-run-started-whose-data-trigger-type-is`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-workflow",
    "seq": 1,
    "id": "run-workflow-e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "fetch-and-summarise",
      "trigger": {
        "type": "",
        "payload": { "url": "https://example.com/report" }
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## run.director-ref

<a id="run.director-ref"></a>
**run.director-ref** · MUST · rows — A `directorRef` (on `run.started` and on `child.spawned`) is a name.

Example `parse/refused.jsonl#a-directorref-holding-a-colon`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "agent:weather",
      "trigger": { "type": "manual", "payload": null }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## run.failure

<a id="run.failure"></a>
**run.failure** · MUST · rows

Type: [`Failure`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#failure-whole`:

```json
{
  "given": {
    "shape": "Failure",
    "value": {
      "message": "m",
      "code": "c",
      "retryable": true,
      "retryAfterMs": 0,
      "rule": "r"
    }
  },
  "answer": "accepted"
}
```

<a id="run.failure.retry-after"></a>
**run.failure.retry-after** · MUST · rows — `retryAfterMs` is how long the producer asks the caller to wait before trying again (a provider's rate-limit hint), from 0 to 86 400 000 (a day).
