# Every role: decision

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [decision.signals-gates-children](#decisionsignals-gates-children)
- [decision.child-hash](#decisionchild-hash)

## decision.signals-gates-children

<a id="decision.signals-gates-children"></a>
**decision.signals-gates-children** · MUST · rows — The decisions of signals, gates and children:

| kind                    | data                                                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `signal.awaited`        | `{ stepId?; signalName: string; correlationId?: string }`                                                                                                                      |
| `signal.abandoned`      | `{ stepId?; signalName; correlationId? }`                                                                                                                                      |
| `gate.opened`           | `{ gateId; type: GateType; stepId?: StepId; call?: ToolCall; request?: unknown; reason?: string; expiresAt?: IsoTime; parked?: { directorHash: string; wentOnHash: string } }` |
| `gate.cleared`          | `{ gateId }`                                                                                                                                                                   |
| `child.spawned`         | `{ stepId?; childRunId: RunId; directorRef: Name; input: { ref: string }; directorHash?: string; pool?: Name; scheduleToStartMs?: integer }`                                   |
| `child.cancelRequested` | `{ childRunId; input?: { kind: string; data: unknown } }`, `kind` a module input's                                                                                             |
| `message.sent`          | `{ messageId: InputId; to: "parent" \| RunId; message: InboundMessage }`                                                                                                       |

Example `parse/refused.jsonl#a-child-cancelrequested-with-a-kernel-input`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-cancelled",
    "seq": 10,
    "id": "run-cancelled-e10",
    "at": "2026-11-24T10:00:09.000Z",
    "causationId": "run-cancelled-e8",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "child.cancelRequested",
    "data": {
      "childRunId": "run-child-1",
      "input": { "kind": "input.cancel", "data": {} }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## decision.child-hash

<a id="decision.child-hash"></a>
**decision.child-hash** · MUST · rows — `child.spawned.directorHash` names the hash of the director the child is to run, the version of it the parent's director carries.
