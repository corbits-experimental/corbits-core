# Every role: child

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [child.end](#childend)
- [child.parent-of](#childparent-of)
- [child.message](#childmessage)

## child.end

<a id="child.end.fields"></a>
**child.end.fields** · MUST · rows — A child's `end` is the child's `status`, its `output` and `error` from its `status` view where it has them, and `usage`, its `treeUsage` when it spent any (`ChildStatus` is `"completed" | "failed" | "cancelled"`).

Example `names/node-inputs.jsonl#a-child-end-with-output`:

```json
{
  "given": {
    "of": "child-end",
    "childRunId": "run-child",
    "end": { "status": "completed", "output": { "ref": "out" } }
  },
  "answer": {
    "kind": "input.childEnded",
    "data": {
      "inputId": "_child-e27ef26bc1a915fd",
      "childRunId": "run-child",
      "end": { "status": "completed", "output": { "ref": "out" } }
    }
  }
}
```

<a id="child.end.hash"></a>
**child.end.hash** · MUST · rows — `<hash>` is the FNV-1a 64-bit hash of the UTF-8 bytes of `childRunId`, as 16 lowercase hex digits (`fnv1a64(text)`).

Example `names/node-inputs.jsonl#a-child-end`:

```json
{
  "given": {
    "of": "child-end",
    "childRunId": "a",
    "end": { "status": "completed" }
  },
  "answer": {
    "kind": "input.childEnded",
    "data": {
      "inputId": "_child-af63dc4c8601ec8c",
      "childRunId": "a",
      "end": { "status": "completed" }
    }
  }
}
```

Why: the id stays within the id charset's bounds however long the child id is.

<a id="child.end.view"></a>
**child.end.view** · MUST · rows — The fold records the end in the parent's `children` view: the child's `status`, and its `output`, `error` and `usage` where `end` has them.

Why: a parent says why a child failed and what it cost without reading the child's log.

## child.parent-of

<a id="child.parent-of"></a>
**child.parent-of** · MUST · rows — `parentOf(state)` reads the link back from a child's `run.started` trigger, its payload, or `undefined` for a run no parent started.

Example `reads/readers.jsonl#parent-of-a-child`:

```json
{
  "given": {
    "run": {
      "events": [
        {
          "v": 1,
          "runId": "child",
          "seq": 1,
          "id": "e1",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "hub", "lease": 1 },
          "kind": "run.started",
          "data": {
            "directorRef": "p",
            "trigger": {
              "type": "parent",
              "payload": {
                "parentRunId": "parent",
                "stepId": "s",
                "input": { "ref": "text:in" }
              }
            }
          }
        }
      ]
    },
    "reader": "parentOf"
  },
  "answer": {
    "parentRunId": "parent",
    "stepId": "s",
    "input": { "ref": "text:in" }
  }
}
```

## child.message

<a id="child.message.not-built"></a>
**child.message.not-built** · MUST · rows — `message.sent` is not yet a kind of the format, and a log that holds one is refused like any unknown kind ([transition.known-kind](transition.md#transition.known-kind)) until a version adds it.

Example `parse/refused.jsonl#a-message-sent-not-yet-a-kind-of-the-format-is-refused-like`:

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
    "kind": "message.sent",
    "data": {
      "messageId": "m1",
      "to": "parent",
      "message": { "content": "hi" }
    }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

<a id="child.message.sent"></a>
**child.message.sent** · MUST · unchecked — A run speaks to its parent or to a live child of its own with a decision, `message.sent { messageId: InputId; to: "parent" | RunId; message: InboundMessage }`.

<a id="child.message.legal"></a>
**child.message.legal** · MUST · unchecked — `message.sent` is a legal transition only when `to` is `"parent"` and `parentOf(state)` names one, or `to` is a child the `children` view holds that has no status.

<a id="child.message.only"></a>
**child.message.only** · MUST · unchecked — Nothing else in the tree is addressed: a sibling or a grandchild is reached through the runs between.
