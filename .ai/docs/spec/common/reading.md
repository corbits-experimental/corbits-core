# Every role: reading

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [reading.absent](#readingabsent)
- [reading.held](#readingheld)

## reading.absent

<a id="reading.absent.not-folded"></a>
**reading.absent.not-folded** · MUST · rows — Nothing folds an absent value as if it were there.

## reading.held

<a id="reading.held.trigger"></a>
**reading.held.trigger** · MUST · rows — A run's state holds the trigger's payload for the run's life.

Example `reads/held.jsonl#a-trigger`:

```json
{
  "given": {
    "run": { "log": "agent-tool-call", "length": 15, "events": [] },
    "values": [{ "seq": 1, "path": "/trigger/payload" }]
  },
  "answer": [{ "seq": 1, "path": "/trigger/payload" }]
}
```

<a id="reading.held.turn"></a>
**reading.held.turn** · MUST · rows — A run's state holds a turn's content until a `turn.compacted` covers it.

Example `reads/held.jsonl#turns-before-compaction`:

```json
{
  "given": {
    "run": { "log": "compaction-failed", "length": 9, "events": [] },
    "through": 5,
    "values": [
      { "seq": 3, "path": "/turn/content" },
      { "seq": 4, "path": "/turn/content" },
      { "seq": 5, "path": "/turn/content" }
    ]
  },
  "answer": [
    { "seq": 3, "path": "/turn/content" },
    { "seq": 4, "path": "/turn/content" },
    { "seq": 5, "path": "/turn/content" }
  ]
}
```

<a id="reading.held.intent"></a>
**reading.held.intent** · MUST · rows — A run's state holds an intent's input until its outcome.

Example `reads/held.jsonl#an-intent-in-flight`:

```json
{
  "given": {
    "run": { "log": "agent-tool-call", "length": 15, "events": [] },
    "through": 8,
    "values": [{ "seq": 8, "path": "/input/call/arguments" }]
  },
  "answer": [{ "seq": 8, "path": "/input/call/arguments" }]
}
```

<a id="reading.held.gate"></a>
**reading.held.gate** · MUST · rows — A run's state holds a gate's request until the gate clears.

Example `reads/held.jsonl#a-gate-open`:

```json
{
  "given": {
    "run": { "log": "agent-answer-gate", "length": 18, "events": [] },
    "through": 11,
    "values": [{ "seq": 10, "path": "/request" }]
  },
  "answer": [{ "seq": 10, "path": "/request" }]
}
```

<a id="reading.held.step"></a>
**reading.held.step** · MUST · rows — A run's state holds a workflow's step values until the run ends.

Example `reads/held.jsonl#step-values-through-4`:

```json
{
  "given": {
    "run": { "log": "workflow-route", "length": 11, "events": [] },
    "through": 4,
    "values": [
      { "seq": 3, "path": "/input/ref" },
      { "seq": 4, "path": "/output/ref" }
    ]
  },
  "answer": [
    { "seq": 3, "path": "/input/ref" },
    { "seq": 4, "path": "/output/ref" }
  ]
}
```

<a id="reading.held.module"></a>
**reading.held.module** · MUST · rows — A run's state holds a module's values (a module's reducer may read its slot) until the run ends.

<a id="reading.held.no-derive"></a>
**reading.held.no-derive** · MUST · rows — No kernel projection derives anything from inside a payload; it carries a value into the state or drops it.

<a id="reading.held.values"></a>
**reading.held.values** · MUST · rows

Type: [`heldValues`](../../EXPORTS.md)

Example `reads/held.jsonl#`:

```json
{}
```
