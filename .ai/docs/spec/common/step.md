# Every role: step

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [step.decisions](#stepdecisions)
- [step.attempts](#stepattempts)
- [step.skipped](#stepskipped)
- [step.takes-input](#steptakes-input)

## step.decisions

<a id="step.decisions"></a>
**step.decisions** · MUST · rows — The decisions of steps and timers:

| kind                    | data                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `step.started`          | `{ stepId; attempt: number; input: { ref: string } }`                               |
| `step.completed`        | `{ stepId; attempt; output: { ref: string }; inputId?: string }`                    |
| `step.failed`           | `{ stepId; attempt; error: Failure; retriesExhausted: boolean; routedTo?: StepId }` |
| `step.attemptScheduled` | `{ stepId; nextAttempt: number; timerId: TimerId; fireAt: IsoTime }`                |
| `step.skipped`          | `{ stepId; by?: StepId }`                                                           |
| `timer.set`             | `{ timerId: TimerId; at: IsoTime }`                                                 |
| `timer.cleared`         | `{ timerId }`                                                                       |

Example `parse/valid.jsonl#a-step-started`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-approval",
    "seq": 3,
    "id": "run-approval-e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "run-approval-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "step.started",
    "data": { "stepId": "deploy", "attempt": 1, "input": { "ref": "json:{}" } }
  },
  "answer": "accepted"
}
```

## step.attempts

<a id="step.attempts"></a>
**step.attempts** · MUST · rows — A step's attempts are counted by the log: its first `step.started` is attempt 1, and a later attempt starts only once `step.attemptScheduled` named it and its timer fired ([transition.retry-timer-set](transition.md#transition.retry-timer-set)).

Example `parse/refused.jsonl#attempt-0`:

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
    "kind": "step.started",
    "data": { "stepId": "s", "attempt": 0, "input": { "ref": "json:null" } }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## step.skipped

<a id="step.skipped.records"></a>
**step.skipped.records** · MUST · rows — `step.skipped` records that a step the log holds nothing of will not run in this run.

Why: A reader learns from the log alone which steps a run left out, and why.

<a id="step.skipped.view"></a>
**step.skipped.view** · MUST · rows — A skipped step's view is `{ stepId, phase: "skipped", attempt: 0, by? }`, attempt 0 meaning never attempted.

<a id="step.skipped.settled"></a>
**step.skipped.settled** · MUST · rows — `skipped` is settled: no `step.started` or `step.attemptScheduled` follows it.

## step.takes-input

<a id="step.takes-input.once"></a>
**step.takes-input.once** · MUST · rows — The log then says which input each step took: an input the log holds, taken by one step at most.

Why: a reader or a director replaying the log reaches the same answer whatever it would choose itself.
