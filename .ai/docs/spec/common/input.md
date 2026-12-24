# Every role: input

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [input.new-input](#inputnew-input)
- [input.message](#inputmessage)
- [input.core-checks-neither](#inputcore-checks-neither)
- [input.cancel](#inputcancel)
- [input.id](#inputid)
- [input.refused](#inputrefused)
- [input.timer](#inputtimer)

## input.new-input

<a id="input.new-input"></a>
**input.new-input** · MUST · rows — Inputs enter through the inbox port as a `NewInput`, the `{ kind, data }` of one of these kinds:

| kind               | data                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `input.message`    | `{ inputId: string; message: InboundMessage; principal?: string; sigs?: Sigs }`                                                  |
| `input.signal`     | `{ inputId; signalName: string; signalId: SignalId; payload: unknown; correlationId?: string; principal?: string; sigs?: Sigs }` |
| `input.cancel`     | `{ inputId; reason: string; origin: "self" \\                                                                                    | "operator" \\ | "parent" \\ | "admin"; principal?: string; sigs?: Sigs }` |
| `input.timer`      | `{ inputId; timerId: TimerId }`                                                                                                  |
| `input.answer`     | `{ inputId; gateId: GateId; answer: GateAnswer }`                                                                                |
| `input.childEnded` | `{ inputId; childRunId: RunId; end: ChildEnd }`                                                                                  |
| `input.refused`    | `{ inputId; kind: string; code: string; rule?: string; message: string }`                                                        |

Example `parse/valid.jsonl#a-input-signal`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-approval",
    "seq": 7,
    "id": "run-approval-e7",
    "at": "2026-11-24T10:00:07.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "input.signal",
    "data": {
      "inputId": "hub-signal-1",
      "signalName": "note",
      "signalId": "signal-note-1",
      "payload": { "text": "deploying after lunch" }
    }
  },
  "answer": "accepted"
}
```

## input.message

<a id="input.message.no-kinds"></a>
**input.message.no-kinds** · MUST · rows — Core has no kinds of message: `InboundMessage` has no field for one and none for what the node found of its sender.

Example `parse/wire-shapes.jsonl#inbound-message-whole`:

```json
{
  "given": {
    "shape": "InboundMessage",
    "value": {
      "from": "a@x",
      "to": ["b@x"],
      "cc": ["c@x"],
      "subject": "s",
      "content": "hi",
      "payload": { "a": 1 },
      "attachments": [
        {
          "name": "f",
          "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "mediaType": "image/png",
          "size": 3
        }
      ],
      "messageId": "m@x",
      "inReplyTo": "n@x",
      "references": ["n@x"],
      "replyTo": "d@x",
      "correlationId": "c",
      "date": "d"
    }
  },
  "answer": "accepted"
}
```

<a id="input.message.from-claimed"></a>
**input.message.from-claimed** · MUST · unobservable — A message's `from` is what the sender claims, never evidence of who sent it.

## input.core-checks-neither

<a id="input.core-checks-neither"></a>
**input.core-checks-neither** · MUST · rows — Core carries both `principal` and `sigs` and checks neither.

## input.cancel

<a id="input.cancel.no-new-work"></a>
**input.cancel.no-new-work** · MUST · rows — From the `input.cancel` on, the log takes no intent but the stops of the run's live sidecars, and no `step.started`, `child.spawned`, `run.completed` or `run.failed` ([transition.cancel-stops-new-work](transition.md#transition.cancel-stops-new-work)).

## input.id

<a id="input.id.non-empty"></a>
**input.id.non-empty** · MUST · rows — `inputId` is a non-empty string on every input, `input.refused` and a module's input included, and the format refuses an empty one.

Example `parse/refused.jsonl#an-empty-inputid-on-a-kernel-input`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "input.message",
    "data": { "inputId": "", "message": {} }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

Why: an empty one would be a key every source could collide on.

<a id="input.id.node-own"></a>
**input.id.node-own** · MUST · rows — Ids are partitioned ([transition.input-id-partition](transition.md#transition.input-id-partition)), and an id beginning `_` is the node's own: the ids it mints for the inputs only it pushes, `_timer-<timerId>` for a timer, `_child-<hash>` for a child's end, and `_cancel` for a parent's cancel.

Example `duties/node.jsonl#a-timer-set-is-owed-its-firing-at-its-time`:

```json
{
  "given": { "run": { "log": "timers", "length": 5, "events": [] } },
  "answer": {
    "start": [],
    "push": [
      {
        "runId": "run-timers",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-deadline", "timerId": "deadline" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ],
    "ack": []
  }
}
```

<a id="input.id.node-own.module"></a>
**input.id.node-own.module** · MUST · rows — The module's input a node pushes in place of a cancel ([child.owed.input](../roles/node.md#child.owed.input)) has the id `<module>:_cancel`, in the module's own part.

<a id="input.id.timer-only"></a>
**input.id.timer-only** · MUST · rows — An id beginning `_timer-` is only `input.timer`'s, so no input can take the id a timer will fire with.

<a id="input.id.callers"></a>
**input.id.callers** · MUST · rows — An id that does not begin `_`, `cancel-order-7` among them, is the caller's.

<a id="input.id.partition-broken"></a>
**input.id.partition-broken** · MUST · rows — A partition broken is `input-id` in `validateTransition` and `invalid-request` in `acceptInput`.

## input.refused

<a id="input.refused.no-id"></a>
**input.refused.no-id** · MUST · rows — `input.refused` spends no input id, and is never pushed.

## input.timer

<a id="input.timer.fired-stays"></a>
**input.timer.fired-stays** · MUST · rows — A timer that has fired stays in `timers`, marked, and its firing was appended under `_timer-<timerId>`.
