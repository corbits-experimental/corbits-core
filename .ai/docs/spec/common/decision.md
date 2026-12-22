# Every role: decision

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [decision.signals-gates-children](#decisionsignals-gates-children)
- [decision.child-hash](#decisionchild-hash)

## decision.signals-gates-children

<a id="decision.signals-gates-children"></a>
**decision.signals-gates-children** · MUST · rows — The decisions of signals, gates and children:

| kind                    | data                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal.awaited`        | `{ stepId?; signalName: string; correlationId?: string }`                                                                                    |
| `signal.abandoned`      | `{ stepId?; signalName; correlationId? }`                                                                                                    |
| `gate.opened`           | `{ gateId; type: GateType; stepId?: StepId; call?: ToolCall; request?: unknown; reason?: string; expiresAt?: IsoTime }`                      |
| `gate.cleared`          | `{ gateId }`                                                                                                                                 |
| `child.spawned`         | `{ stepId?; childRunId: RunId; directorRef: Name; input: { ref: string }; directorHash?: string; pool?: Name; scheduleToStartMs?: integer }` |
| `child.cancelRequested` | `{ childRunId }`                                                                                                                             |
| `message.sent`          | `{ messageId: InputId; to: "parent" \| RunId; message: InboundMessage }`                                                                     |

Example `parse/valid.jsonl#a-gate-cleared`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 12,
    "id": "run-answer-e12",
    "at": "2026-11-24T10:00:11.000Z",
    "causationId": "run-answer-e11",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "gate.cleared",
    "data": { "gateId": "answer-call-1" }
  },
  "answer": "accepted"
}
```

## decision.child-hash

<a id="decision.child-hash"></a>
**decision.child-hash** · MUST · rows — `child.spawned.directorHash` names the hash of the director the child is to run, the version of it the parent's director carries.
