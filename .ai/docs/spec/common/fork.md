# Every role: fork

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [fork.cut](#forkcut)

## fork.cut

<a id="fork.cut"></a>
**fork.cut** · MUST · rows — A log may be cut where a batch ends: its first `n` events are a log when

| a log may be cut after its first `n` events, where a batch ends, when | which is                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------- |
| `n` is the head                                                       |                                                             |
| `n` is 1                                                              | `run.started` alone, as a node leaves every run             |
| event `n + 1` is an input or an outcome                               | the cause that begins every later batch                     |
| event `n + 1` is the node's `values.erased`                           | [erase.record.append](../roles/node.md#erase.record.append) |

Example `verdicts/fork-cut.jsonl#agent-answer-gate-through-1`:

```json
{
  "given": {
    "run": { "log": "agent-answer-gate", "length": 18, "events": [] },
    "through": 1
  },
  "answer": { "copied": 1 }
}
```

Why: Anywhere else would part a cause from its decisions or a decision from the intents decided with it.
