# Every role: conversation

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [conversation.kinds](#conversationkinds)
- [conversation.compacted](#conversationcompacted)

## conversation.kinds

<a id="conversation.kinds"></a>
**conversation.kinds** · MUST · rows — The conversation's decisions:

| kind             | data                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `turn.appended`  | `{ turn: Turn }`                                                                         |
| `turn.compacted` | `{ fromSeq: number; toSeq: number; summary: Turn[]; compactor: string; reason: string }` |
| `usage.recorded` | `{ usage: TokenUsage; source: InferenceSourceRef }`                                      |
| `checkpoint`     | `{ message: string }`                                                                    |

Example `parse/valid.jsonl#a-turn-appended`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 3,
    "id": "run-answer-e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "run-answer-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "turn.appended",
    "data": {
      "turn": {
        "role": "user",
        "content": [{ "type": "text", "text": "Publish the tides post." }],
        "at": "2026-11-24T10:00:00.000Z"
      }
    }
  },
  "answer": "accepted"
}
```

## conversation.compacted

<a id="conversation.compacted"></a>
**conversation.compacted** · MUST · rows — `turn.compacted` replaces, in the `conversation` view only, every `turn.appended` whose `seq` is in `[fromSeq, toSeq]` with `summary`.

<a id="conversation.compacted.stays"></a>
**conversation.compacted.stays** · MUST · unobservable — The replaced events stay in the log.
