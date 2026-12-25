# Every role: transition

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [transition.seq-follows-head](#transitionseq-follows-head)
- [transition.run-started-first](#transitionrun-started-first)
- [transition.run-started-once](#transitionrun-started-once)
- [transition.same-run](#transitionsame-run)
- [transition.ended-records-only](#transitionended-records-only)
- [transition.unserved-codes](#transitionunserved-codes)
- [transition.resolved-second](#transitionresolved-second)
- [transition.resolved-names-director](#transitionresolved-names-director)
- [transition.resolved-changes-hash](#transitionresolved-changes-hash)
- [transition.decision-caused](#transitiondecision-caused)
- [transition.known-kind](#transitionknown-kind)
- [transition.module-declared](#transitionmodule-declared)
- [transition.erased-before](#transitionerased-before)
- [transition.intent-id-unused](#transitionintent-id-unused)
- [transition.outcome-in-flight](#transitionoutcome-in-flight)
- [transition.outcome-same-op](#transitionoutcome-same-op)
- [transition.outcome-caused-by-intent](#transitionoutcome-caused-by-intent)
- [transition.input-id-unused](#transitioninput-id-unused)
- [transition.input-id-partition](#transitioninput-id-partition)
- [transition.signal-name-free](#transitionsignal-name-free)
- [transition.timer-input-id](#transitiontimer-input-id)
- [transition.timer-held-unfired](#transitiontimer-held-unfired)
- [transition.cancel-stops-new-work](#transitioncancel-stops-new-work)
- [transition.cancel-requested](#transitioncancel-requested)
- [transition.start-first-attempt](#transitionstart-first-attempt)
- [transition.start-from-pending](#transitionstart-from-pending)
- [transition.start-scheduled-attempt](#transitionstart-scheduled-attempt)
- [transition.settle-known-step](#transitionsettle-known-step)
- [transition.settle-running](#transitionsettle-running)
- [transition.settle-attempt](#transitionsettle-attempt)
- [transition.taken-input-held](#transitiontaken-input-held)
- [transition.taken-input-free](#transitiontaken-input-free)
- [transition.retry-known-step](#transitionretry-known-step)
- [transition.retry-unsettled-or-failed](#transitionretry-unsettled-or-failed)
- [transition.retry-later-attempt](#transitionretry-later-attempt)
- [transition.retry-timer-set](#transitionretry-timer-set)
- [transition.skip-unseen](#transitionskip-unseen)
- [transition.skip-by-settled](#transitionskip-by-settled)
- [transition.stop-live-step](#transitionstop-live-step)
- [transition.stop-by-settled](#transitionstop-by-settled)
- [transition.timer-set-unspent](#transitiontimer-set-unspent)
- [transition.timer-clear-set](#transitiontimer-clear-set)
- [transition.signal-step-known](#transitionsignal-step-known)
- [transition.abandon-matches-await](#transitionabandon-matches-await)
- [transition.gate-opened-once](#transitiongate-opened-once)
- [transition.gate-open](#transitiongate-open)
- [transition.child-new](#transitionchild-new)
- [transition.child-known](#transitionchild-known)
- [transition.child-ends-once](#transitionchild-ends-once)
- [transition.message-receiver](#transitionmessage-receiver)
- [transition.message-id-free](#transitionmessage-id-free)
- [transition.compaction-behind](#transitioncompaction-behind)

## transition.seq-follows-head

<a id="transition.seq-follows-head"></a>
**transition.seq-follows-head** · MUST · rows — `seq` is the head plus one (refused `sequence`; judges any).

Example `transitions/refused.jsonl#seq-skips-one`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 5,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "checkpoint",
        "data": { "message": "gap" }
      }
    ]
  },
  "answer": { "refused": { "code": "sequence" } }
}
```

## transition.run-started-first

<a id="transition.run-started-first"></a>
**transition.run-started-first** · MUST · rows — the event at seq 1 is `run.started` (refused `phase`; judges any).

Example `transitions/refused.jsonl#a-log-opens-with-another-kind`:

```json
{
  "given": {
    "events": [
      {
        "v": 1,
        "runId": "run-inline",
        "seq": 1,
        "id": "run-inline-x1",
        "at": "2026-11-24T10:00:00.000Z",
        "actor": { "executorId": "hub", "lease": 1 },
        "kind": "checkpoint",
        "data": { "message": "first" }
      }
    ]
  },
  "answer": { "refused": { "code": "phase" } }
}
```

## transition.run-started-once

<a id="transition.run-started-once"></a>
**transition.run-started-once** · MUST · rows — only at seq 1 (refused `phase`; judges `run.started`).

Example `transitions/refused.jsonl#run-started-again`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 2,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 3,
        "id": "run-workflow-x3",
        "at": "2026-11-24T10:00:02.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "run.started",
        "data": {
          "directorRef": "fetch-and-summarise",
          "trigger": { "type": "manual", "payload": null }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "phase" } }
}
```

## transition.same-run

<a id="transition.same-run"></a>
**transition.same-run** · MUST · rows — `runId` is the run's, as `run.started` named it (refused `run-id`; judges any).

Example `transitions/refused.jsonl#an-event-of-another-run`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-other",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "checkpoint",
        "data": { "message": "stray" }
      }
    ]
  },
  "answer": { "refused": { "code": "run-id" } }
}
```

## transition.ended-records-only

<a id="transition.ended-records-only"></a>
**transition.ended-records-only** · MUST · rows — after a terminal event only outcomes, `input.refused`, `values.erased` and an `intent.isolation.stop` of a sidecar the `isolation` view holds `live` (refused `terminal-phase`; judges any).

Example `transitions/refused.jsonl#a-decision-after-the-run-completed`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 12,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 13,
        "id": "run-workflow-x13",
        "at": "2026-11-24T10:00:12.000Z",
        "causationId": "run-workflow-e7",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "checkpoint",
        "data": { "message": "late" }
      }
    ]
  },
  "answer": { "refused": { "code": "terminal-phase" } }
}
```

## transition.unserved-codes

<a id="transition.unserved-codes"></a>
**transition.unserved-codes** · MUST · rows — `schedule-to-start-exceeded` only at seq 2, where the log is `run.started` alone; `unserved-after-start` never at seq 2 (refused `phase`; judges `run.failed`).

## transition.resolved-second

<a id="transition.resolved-second"></a>
**transition.resolved-second** · MUST · rows — the event at seq 2 is `director.resolved`, or the node's end of a start no executor took: `run.failed` `schedule-to-start-exceeded`, or the `input.cancel` it records (refused `phase`; judges any).

Example `transitions/refused.jsonl#a-decision-at-seq-2`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 1,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 2,
        "id": "run-workflow-x2",
        "at": "2026-11-24T10:00:01.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "checkpoint",
        "data": { "message": "too soon" }
      }
    ]
  },
  "answer": { "refused": { "code": "phase" } }
}
```

## transition.resolved-names-director

<a id="transition.resolved-names-director"></a>
**transition.resolved-names-director** · MUST · rows — `directorRef` is `run.started`'s (refused `director`; judges `director.resolved`).

Example `transitions/refused.jsonl#director-resolved-at-seq-2-names-another-director`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 1,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 2,
        "id": "run-workflow-x2",
        "at": "2026-11-24T10:00:01.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "director.resolved",
        "data": { "directorRef": "other", "directorHash": "sha256-workflow" }
      }
    ]
  },
  "answer": { "refused": { "code": "director" } }
}
```

## transition.resolved-changes-hash

<a id="transition.resolved-changes-hash"></a>
**transition.resolved-changes-hash** · MUST · rows — `directorHash` differs from the status view's (refused `director`; judges `director.resolved`).

Example `transitions/refused.jsonl#director-resolved-repeats-the-current-hash`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "director.resolved",
        "data": {
          "directorRef": "fetch-and-summarise",
          "directorHash": "sha256-workflow"
        }
      }
    ]
  },
  "answer": { "refused": { "code": "director" } }
}
```

## transition.decision-caused

<a id="transition.decision-caused"></a>
**transition.decision-caused** · MUST · rows — `causationId` is present (`run.started` and `values.erased` take none) (refused `causation`; judges decisions).

Example `transitions/refused.jsonl#a-decision-with-no-cause`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "checkpoint",
        "data": { "message": "why?" }
      }
    ]
  },
  "answer": { "refused": { "code": "causation" } }
}
```

## transition.known-kind

<a id="transition.known-kind"></a>
**transition.known-kind** · MUST · rows — the kind is the kernel's or spelled as a module's (refused `unknown-kind`; judges any).

Example `parse/refused.jsonl#an-unknown-kernel-kind`:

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
    "kind": "checkpointed",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

## transition.module-declared

<a id="transition.module-declared"></a>
**transition.module-declared** · MUST · rows — the latest `director.resolved` declares the kind's module, but for an outcome whose `intentId` names an intent in flight, whatever its kind (refused `undeclared-module`; judges module kinds).

Example `transitions/refused.jsonl#a-module-decision-the-director-does-not-declare`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "audit:noted",
        "data": { "data": 1 }
      }
    ]
  },
  "answer": { "refused": { "code": "undeclared-module" } }
}
```

## transition.erased-before

<a id="transition.erased-before"></a>
**transition.erased-before** · MUST · rows — each of `values` names an event before it (refused `erasure`; judges `values.erased`).

Example `transitions/refused.jsonl#values-erased-naming-a-seq-past-it`:

```json
{
  "given": {
    "log": "parent-child",
    "length": 7,
    "events": [
      {
        "v": 1,
        "runId": "run-parent",
        "seq": 8,
        "id": "run-parent-x8",
        "at": "2026-11-24T10:00:30.000Z",
        "actor": { "executorId": "hub", "lease": 3 },
        "kind": "values.erased",
        "data": { "values": [{ "seq": 8, "path": "/output/ref" }] }
      }
    ]
  },
  "answer": { "refused": { "code": "erasure" } }
}
```

## transition.intent-id-unused

<a id="transition.intent-id-unused"></a>
**transition.intent-id-unused** · MUST · rows — `intentId` is in no earlier intent of the run (refused `duplicate-intent`; judges intents).

Example `transitions/refused.jsonl#an-intent-id-in-flight-used-again`:

```json
{
  "given": {
    "log": "in-flight-order",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-in-flight-order",
        "seq": 6,
        "id": "run-in-flight-order-x6",
        "at": "2026-11-24T10:00:05.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "intent.tools.list",
        "data": { "intentId": "send-1", "input": {} }
      }
    ]
  },
  "answer": { "refused": { "code": "duplicate-intent" } }
}
```

## transition.outcome-in-flight

<a id="transition.outcome-in-flight"></a>
**transition.outcome-in-flight** · MUST · rows — `intentId` names an intent in flight (refused `unknown-intent`; judges outcomes).

Example `transitions/refused.jsonl#an-outcome-of-an-intent-never-issued`:

```json
{
  "given": {
    "log": "in-flight-order",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-in-flight-order",
        "seq": 6,
        "id": "run-in-flight-order-x6",
        "at": "2026-11-24T10:00:05.000Z",
        "causationId": "run-in-flight-order-e5",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "outcome.tools.list",
        "data": {
          "intentId": "tools-9",
          "result": { "ok": true, "output": { "tools": [] } }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-intent" } }
}
```

## transition.outcome-same-op

<a id="transition.outcome-same-op"></a>
**transition.outcome-same-op** · MUST · rows — that intent is of the outcome's port and op (refused `unknown-intent`; judges outcomes).

Example `transitions/refused.jsonl#an-outcome-of-another-op`:

```json
{
  "given": {
    "log": "in-flight-order",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-in-flight-order",
        "seq": 6,
        "id": "run-in-flight-order-x6",
        "at": "2026-11-24T10:00:05.000Z",
        "causationId": "run-in-flight-order-e4",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "outcome.tools.list",
        "data": {
          "intentId": "send-1",
          "result": { "ok": true, "output": { "tools": [] } }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-intent" } }
}
```

## transition.outcome-caused-by-intent

<a id="transition.outcome-caused-by-intent"></a>
**transition.outcome-caused-by-intent** · MUST · rows — `causationId` is that intent's event id (refused `causation`; judges outcomes).

## transition.input-id-unused

<a id="transition.input-id-unused"></a>
**transition.input-id-unused** · MUST · rows — `inputId` is in no earlier input of the run (refused `duplicate-input`; judges inputs but `input.refused`).

Example `transitions/refused.jsonl#an-input-id-appended-twice`:

```json
{
  "given": {
    "log": "signals",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-signals",
        "seq": 6,
        "id": "run-signals-x6",
        "at": "2026-11-24T10:00:05.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.signal",
        "data": {
          "inputId": "hub-signal-1",
          "signalName": "approved",
          "signalId": "signal-9",
          "payload": null
        }
      }
    ]
  },
  "answer": { "refused": { "code": "duplicate-input" } }
}
```

## transition.input-id-partition

<a id="transition.input-id-partition"></a>
**transition.input-id-partition** · MUST · rows — a module input's `inputId` begins `<module>:` and goes on; a kernel input's holds no colon, and only `input.timer`'s begins `_timer-` (refused `input-id`; judges inputs but `input.refused`).

Example `transitions/refused.jsonl#a-kernel-input-id-holding-a-colon`:

```json
{
  "given": {
    "log": "signals",
    "length": 2,
    "events": [
      {
        "v": 1,
        "runId": "run-signals",
        "seq": 3,
        "id": "run-signals-x3",
        "at": "2026-11-24T10:00:02.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.signal",
        "data": {
          "inputId": "hub:1",
          "signalName": "note",
          "signalId": "signal-9",
          "payload": null
        }
      }
    ]
  },
  "answer": { "refused": { "code": "input-id" } }
}
```

## transition.signal-name-free

<a id="transition.signal-name-free"></a>
**transition.signal-name-free** · MUST · rows — `signalName` is neither spelled as a module input's kind nor `input.message` (refused `signal-name`; judges `input.signal`).

## transition.timer-input-id

<a id="transition.timer-input-id"></a>
**transition.timer-input-id** · MUST · rows — `inputId` is `_timer-<timerId>` (refused `timer`; judges `input.timer`).

Example `transitions/refused.jsonl#a-timer-fired-under-another-input-id`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 6,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 7,
        "id": "run-workflow-x7",
        "at": "2026-11-24T10:00:06.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.timer",
        "data": { "inputId": "fire-1", "timerId": "retry-fetch-2" }
      }
    ]
  },
  "answer": { "refused": { "code": "timer" } }
}
```

## transition.timer-held-unfired

<a id="transition.timer-held-unfired"></a>
**transition.timer-held-unfired** · MUST · rows — the `timers` view holds the timer, unfired (refused `timer`; judges `input.timer`).

Example `transitions/refused.jsonl#a-timer-fired-that-was-never-set`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.timer",
        "data": { "inputId": "_timer-t0", "timerId": "t0" }
      }
    ]
  },
  "answer": { "refused": { "code": "timer" } }
}
```

## transition.cancel-stops-new-work

<a id="transition.cancel-stops-new-work"></a>
**transition.cancel-stops-new-work** · MUST · rows — no `input.cancel` came before (an intent after the end is judged by `ended-records-only` alone) (refused `phase`; judges intents, `run.completed`, `run.failed`, `step.started`, `step.skipped`, `child.spawned`, `cancel.propagated` with `by`).

Example `transitions/refused.jsonl#run-completed-after-input-cancel`:

```json
{
  "given": {
    "log": "gate-left-open",
    "length": 7,
    "events": [
      {
        "v": 1,
        "runId": "run-gate-left-open",
        "seq": 8,
        "id": "run-gate-left-open-x8",
        "at": "2026-11-24T10:00:07.000Z",
        "causationId": "run-gate-left-open-e7",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "run.completed",
        "data": {}
      }
    ]
  },
  "answer": { "refused": { "code": "phase" } }
}
```

## transition.cancel-requested

<a id="transition.cancel-requested"></a>
**transition.cancel-requested** · MUST · rows — an `input.cancel` came before (refused `phase`; judges `run.cancelled`, `cancel.propagated` without `by`).

Example `transitions/refused.jsonl#run-cancelled-without-input-cancel`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "run.cancelled",
        "data": {}
      }
    ]
  },
  "answer": { "refused": { "code": "phase" } }
}
```

## transition.start-first-attempt

<a id="transition.start-first-attempt"></a>
**transition.start-first-attempt** · MUST · rows — a step the `steps` view does not hold starts at attempt 1 (refused `attempt`; judges `step.started`).

Example `transitions/refused.jsonl#a-step-s-first-step-started-at-attempt-7`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.started",
        "data": {
          "stepId": "late",
          "attempt": 7,
          "input": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "attempt" } }
}
```

## transition.start-from-pending

<a id="transition.start-from-pending"></a>
**transition.start-from-pending** · MUST · rows — a step the `steps` view holds is `pending` (refused `step-already-started`; judges `step.started`).

Example `transitions/refused.jsonl#step-started-for-a-running-step`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.started",
        "data": {
          "stepId": "fetch",
          "attempt": 1,
          "input": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "step-already-started" } }
}
```

## transition.start-scheduled-attempt

<a id="transition.start-scheduled-attempt"></a>
**transition.start-scheduled-attempt** · MUST · rows — a `pending` step starts at the attempt it was scheduled for (refused `attempt`; judges `step.started`).

Example `transitions/refused.jsonl#a-retry-started-at-another-attempt-than-scheduled`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 7,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 8,
        "id": "run-workflow-x8",
        "at": "2026-11-24T10:00:07.000Z",
        "causationId": "run-workflow-e7",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.started",
        "data": {
          "stepId": "fetch",
          "attempt": 3,
          "input": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "attempt" } }
}
```

## transition.settle-known-step

<a id="transition.settle-known-step"></a>
**transition.settle-known-step** · MUST · rows — the `steps` view holds the step (refused `unknown-step`; judges `step.completed`, `step.failed`).

Example `transitions/refused.jsonl#step-completed-for-a-step-the-log-does-not-hold`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.completed",
        "data": {
          "stepId": "ghost",
          "attempt": 1,
          "output": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-step" } }
}
```

## transition.settle-running

<a id="transition.settle-running"></a>
**transition.settle-running** · MUST · rows — the step is `running` (refused `step-phase`; judges `step.completed`, `step.failed`).

Example `transitions/refused.jsonl#step-completed-for-a-failed-step`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 4,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 5,
        "id": "run-workflow-x5",
        "at": "2026-11-24T10:00:04.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.completed",
        "data": {
          "stepId": "fetch",
          "attempt": 1,
          "output": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "step-phase" } }
}
```

## transition.settle-attempt

<a id="transition.settle-attempt"></a>
**transition.settle-attempt** · MUST · rows — `attempt` is the step's (refused `attempt`; judges `step.completed`, `step.failed`).

Example `transitions/refused.jsonl#step-completed-for-another-attempt`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.completed",
        "data": {
          "stepId": "fetch",
          "attempt": 2,
          "output": { "ref": "json:null" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "attempt" } }
}
```

## transition.taken-input-held

<a id="transition.taken-input-held"></a>
**transition.taken-input-held** · MUST · rows — an `inputId` given names an input the log holds (refused `unknown-input`; judges `step.completed`, `step.failed`).

Example `transitions/refused.jsonl#step-completed-taking-an-input-the-log-does-not-hold`:

```json
{
  "given": {
    "log": "signals",
    "length": 4,
    "events": [
      {
        "v": 1,
        "runId": "run-signals",
        "seq": 5,
        "id": "run-signals-x5",
        "at": "2026-11-24T10:00:04.000Z",
        "causationId": "run-signals-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.completed",
        "data": {
          "stepId": "approve",
          "attempt": 1,
          "output": { "ref": "json:null" },
          "inputId": "hub-signal-9"
        }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-input" } }
}
```

## transition.taken-input-free

<a id="transition.taken-input-free"></a>
**transition.taken-input-free** · MUST · rows — no other step took that input (refused `input-taken`; judges `step.completed`, `step.failed`).

Example `transitions/refused.jsonl#step-completed-taking-an-input-another-step-took`:

```json
{
  "given": {
    "log": "signals",
    "length": 11,
    "events": [
      {
        "v": 1,
        "runId": "run-signals",
        "seq": 12,
        "id": "run-signals-x12",
        "at": "2026-11-24T10:00:11.000Z",
        "causationId": "run-signals-e9",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.completed",
        "data": {
          "stepId": "read-note",
          "attempt": 1,
          "output": { "ref": "json:null" },
          "inputId": "hub-signal-1"
        }
      }
    ]
  },
  "answer": { "refused": { "code": "input-taken" } }
}
```

## transition.retry-known-step

<a id="transition.retry-known-step"></a>
**transition.retry-known-step** · MUST · rows — the `steps` view holds the step (refused `unknown-step`; judges `step.attemptScheduled`).

## transition.retry-unsettled-or-failed

<a id="transition.retry-unsettled-or-failed"></a>
**transition.retry-unsettled-or-failed** · MUST · rows — the step has not settled, or failed (refused `step-phase`; judges `step.attemptScheduled`).

## transition.retry-later-attempt

<a id="transition.retry-later-attempt"></a>
**transition.retry-later-attempt** · MUST · rows — `nextAttempt` is greater than the step's attempt (refused `attempt`; judges `step.attemptScheduled`).

## transition.retry-timer-set

<a id="transition.retry-timer-set"></a>
**transition.retry-timer-set** · MUST · rows — the `timers` view holds `timerId`, unfired (refused `timer`; judges `step.attemptScheduled`).

## transition.skip-unseen

<a id="transition.skip-unseen"></a>
**transition.skip-unseen** · MUST · rows — the `steps` view does not hold the step (refused `step-phase`; judges `step.skipped`).

Example `transitions/refused.jsonl#step-skipped-for-a-step-the-log-holds`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.skipped",
        "data": { "stepId": "fetch" }
      }
    ]
  },
  "answer": { "refused": { "code": "step-phase" } }
}
```

## transition.skip-by-settled

<a id="transition.skip-by-settled"></a>
**transition.skip-by-settled** · MUST · rows — a `by` given is a step that is `skipped`, `routed`, `completed` or `failed` (refused `step-phase`; judges `step.skipped`).

Example `transitions/refused.jsonl#step-skipped-by-a-step-that-has-not-settled`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "step.skipped",
        "data": { "stepId": "summarise", "by": "fetch" }
      }
    ]
  },
  "answer": { "refused": { "code": "step-phase" } }
}
```

## transition.stop-live-step

<a id="transition.stop-live-step"></a>
**transition.stop-live-step** · MUST · rows — the `steps` view holds the step and it has not settled (refused `step-phase`; judges `cancel.propagated`).

Example `transitions/refused.jsonl#cancel-propagated-for-a-step-the-log-does-not-hold`:

```json
{
  "given": {
    "log": "cancelled-in-flight",
    "length": 8,
    "events": [
      {
        "v": 1,
        "runId": "run-cancelled",
        "seq": 9,
        "id": "run-cancelled-x9",
        "at": "2026-11-24T10:00:08.000Z",
        "causationId": "run-cancelled-e8",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "cancel.propagated",
        "data": { "stepId": "ghost" }
      }
    ]
  },
  "answer": { "refused": { "code": "step-phase" } }
}
```

## transition.stop-by-settled

<a id="transition.stop-by-settled"></a>
**transition.stop-by-settled** · MUST · rows — a `by` given is a step that is `completed` or `failed` (refused `step-phase`; judges `cancel.propagated`).

Example `transitions/refused.jsonl#cancel-propagated-by-a-step-that-has-not-settled`:

```json
{
  "given": {
    "log": "workflow-race",
    "length": 6,
    "events": [
      {
        "v": 1,
        "runId": "run-race",
        "seq": 7,
        "id": "run-race-x7",
        "at": "2026-11-24T10:00:06.000Z",
        "causationId": "run-race-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "cancel.propagated",
        "data": { "stepId": "answer-reminder", "by": "answer" }
      }
    ]
  },
  "answer": { "refused": { "code": "step-phase" } }
}
```

## transition.timer-set-unspent

<a id="transition.timer-set-unspent"></a>
**transition.timer-set-unspent** · MUST · rows — the timer has not fired: `_timer-<timerId>` is in no earlier input (refused `timer`; judges `timer.set`).

Example `transitions/refused.jsonl#timer-set-for-a-timer-that-fired`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 7,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 8,
        "id": "run-workflow-x8",
        "at": "2026-11-24T10:00:07.000Z",
        "causationId": "run-workflow-e7",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "timer.set",
        "data": { "timerId": "retry-fetch-2", "at": "2026-11-24T10:05:00.000Z" }
      }
    ]
  },
  "answer": { "refused": { "code": "timer" } }
}
```

## transition.timer-clear-set

<a id="transition.timer-clear-set"></a>
**transition.timer-clear-set** · MUST · rows — the `timers` view holds the timer (refused `timer`; judges `timer.cleared`).

Example `transitions/refused.jsonl#timer-cleared-for-a-timer-never-set`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "timer.cleared",
        "data": { "timerId": "ghost" }
      }
    ]
  },
  "answer": { "refused": { "code": "timer" } }
}
```

## transition.signal-step-known

<a id="transition.signal-step-known"></a>
**transition.signal-step-known** · MUST · rows — a `stepId` given is one the `steps` view holds (refused `unknown-step`; judges `signal.awaited`, `signal.abandoned`).

Example `transitions/refused.jsonl#signal-awaited-for-a-step-the-log-does-not-hold`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "causationId": "run-workflow-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "signal.awaited",
        "data": { "stepId": "ghost", "signalName": "go" }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-step" } }
}
```

## transition.abandon-matches-await

<a id="transition.abandon-matches-await"></a>
**transition.abandon-matches-await** · MUST · rows — when the step has an await, one has the same `signalName` and `correlationId` (refused `signal`; judges `signal.abandoned`).

Example `transitions/refused.jsonl#signal-abandoned-under-another-name-than-the-step-s-await`:

```json
{
  "given": {
    "log": "signals",
    "length": 4,
    "events": [
      {
        "v": 1,
        "runId": "run-signals",
        "seq": 5,
        "id": "run-signals-x5",
        "at": "2026-11-24T10:00:04.000Z",
        "causationId": "run-signals-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "signal.abandoned",
        "data": { "stepId": "approve", "signalName": "rejected" }
      }
    ]
  },
  "answer": { "refused": { "code": "signal" } }
}
```

## transition.gate-opened-once

<a id="transition.gate-opened-once"></a>
**transition.gate-opened-once** · MUST · rows — the `gates` view does not hold the gate (refused `duplicate-gate`; judges `gate.opened`).

Example `transitions/refused.jsonl#a-gate-opened-twice`:

```json
{
  "given": {
    "log": "gate-left-open",
    "length": 4,
    "events": [
      {
        "v": 1,
        "runId": "run-gate-left-open",
        "seq": 5,
        "id": "run-gate-left-open-x5",
        "at": "2026-11-24T10:00:04.000Z",
        "causationId": "run-gate-left-open-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "gate.opened",
        "data": { "gateId": "gate-copy", "type": "answer" }
      }
    ]
  },
  "answer": { "refused": { "code": "duplicate-gate" } }
}
```

## transition.gate-open

<a id="transition.gate-open"></a>
**transition.gate-open** · MUST · rows — the `gates` view holds the gate (refused `unknown-gate`; judges `gate.cleared`, `input.answer`).

Example `transitions/refused.jsonl#gate-cleared-for-a-gate-already-cleared`:

```json
{
  "given": {
    "log": "gate-left-open",
    "length": 6,
    "events": [
      {
        "v": 1,
        "runId": "run-gate-left-open",
        "seq": 7,
        "id": "run-gate-left-open-x7",
        "at": "2026-11-24T10:00:06.000Z",
        "causationId": "run-gate-left-open-e5",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "gate.cleared",
        "data": { "gateId": "gate-copy" }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-gate" } }
}
```

## transition.child-new

<a id="transition.child-new"></a>
**transition.child-new** · MUST · rows — the `children` view does not hold the child (refused `child-already-spawned`; judges `child.spawned`).

## transition.child-known

<a id="transition.child-known"></a>
**transition.child-known** · MUST · rows — the `children` view holds the child (refused `unknown-child`; judges `child.cancelRequested`, `input.childEnded`).

Example `transitions/refused.jsonl#input-childended-for-a-child-never-spawned`:

```json
{
  "given": {
    "log": "workflow-retry",
    "length": 3,
    "events": [
      {
        "v": 1,
        "runId": "run-workflow",
        "seq": 4,
        "id": "run-workflow-x4",
        "at": "2026-11-24T10:00:03.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.childEnded",
        "data": {
          "inputId": "_child-ghost",
          "childRunId": "ghost",
          "end": { "status": "completed" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "unknown-child" } }
}
```

## transition.child-ends-once

<a id="transition.child-ends-once"></a>
**transition.child-ends-once** · MUST · rows — the child has no status in the `children` view (refused `child-ended`; judges `input.childEnded`).

Example `transitions/refused.jsonl#a-second-input-childended-for-a-child-that-has-ended`:

```json
{
  "given": {
    "log": "parent-child",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-parent",
        "seq": 6,
        "id": "run-parent-x6",
        "at": "2026-11-24T10:00:06.000Z",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "input.childEnded",
        "data": {
          "inputId": "_child-again",
          "childRunId": "run-parent-summary",
          "end": { "status": "failed" }
        }
      }
    ]
  },
  "answer": { "refused": { "code": "child-ended" } }
}
```

## transition.message-receiver

<a id="transition.message-receiver"></a>
**transition.message-receiver** · MUST · rows — `to` is `parent` and the run's trigger names one, or a child the `children` view holds that has no status (refused `message-receiver`; judges `message.sent`).

## transition.message-id-free

<a id="transition.message-id-free"></a>
**transition.message-id-free** · MUST · rows — `messageId` is no earlier message's, does not begin `_` and holds no colon (refused `message-id`; judges `message.sent`).

## transition.compaction-behind

<a id="transition.compaction-behind"></a>
**transition.compaction-behind** · MUST · rows — `fromSeq <= toSeq < seq` (refused `compaction`; judges `turn.compacted`).

Example `transitions/refused.jsonl#a-compaction-reaching-its-own-seq`:

```json
{
  "given": {
    "log": "compaction-failed",
    "length": 5,
    "events": [
      {
        "v": 1,
        "runId": "run-compaction",
        "seq": 6,
        "id": "run-compaction-x6",
        "at": "2026-11-24T10:00:05.000Z",
        "causationId": "run-compaction-e1",
        "actor": { "executorId": "executor-a", "lease": 2 },
        "kind": "turn.compacted",
        "data": {
          "fromSeq": 3,
          "toSeq": 6,
          "summary": [],
          "compactor": "c",
          "reason": "r"
        }
      }
    ]
  },
  "answer": { "refused": { "code": "compaction" } }
}
```
