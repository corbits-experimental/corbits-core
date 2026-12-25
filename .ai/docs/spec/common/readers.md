# Every role: readers

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [readers.text-of](#readerstext-of)
- [readers.last-reply](#readerslast-reply)
- [readers.tool-results](#readerstool-results)
- [readers.tool-result-view](#readerstool-result-view)
- [readers.answers](#readersanswers)
- [readers.answered-gate](#readersanswered-gate)
- [readers.total-usage](#readerstotal-usage)
- [readers.tree-usage](#readerstree-usage)
- [readers.report](#readersreport)
- [readers.waiting-on](#readerswaiting-on)
- [readers.waiting-absent](#readerswaiting-absent)
- [readers.director-address](#readersdirector-address)
- [readers.settled](#readerssettled)

## readers.text-of

<a id="readers.text-of"></a>
**readers.text-of** · MUST · rows

Type: [`textOf`](../../EXPORTS.md)

Example `reads/text-of.jsonl#`:

```json
{}
```

<a id="readers.text-of.blocks"></a>
**readers.text-of.blocks** · MUST · rows — `textOf` joins the text, refusal and safety blocks by new lines (thinking and calls left out), and trims the whole at both ends of what ECMAScript's `String.prototype.trim` takes off.

Example `reads/text-of.jsonl#a-turn`:

```json
{
  "given": {
    "role": "assistant",
    "content": [
      { "type": "thinking", "thinking": "hm" },
      { "type": "text", "text": "Yes." },
      { "type": "tool_call", "id": "c", "name": "t", "arguments": {} },
      { "type": "refusal", "reason": "Not that." },
      { "type": "safety_rating", "blockReason": "Blocked." }
    ],
    "at": "2026-11-24T10:00:00.000Z"
  },
  "answer": "Yes.\nNot that.\nBlocked."
}
```

<a id="readers.text-of.result"></a>
**readers.text-of.result** · MUST · rows — `textOf` reads a string as it is, not trimmed, and a structured result as its JCS ([value.size.jcs](value.md#value.size.jcs)). Whoever reads what a tool gave knows it for that, and never reads an object as a turn, whatever keys it holds.

Example `reads/text-of.jsonl#a-string`:

```json
{ "given": "plain", "answer": "plain" }
```

## readers.last-reply

<a id="readers.last-reply"></a>
**readers.last-reply** · MUST · rows — `lastReply(state): string | undefined` is `textOf` the latest assistant turn, `undefined` before the first.

Example `reads/readers.jsonl#last-reply`:

```json
{
  "given": {
    "run": { "log": "agent-tool-call", "length": 15, "events": [] },
    "reader": "lastReply"
  },
  "answer": "It is 18C and sunny in Paris."
}
```

## readers.tool-results

<a id="readers.tool-results"></a>
**readers.tool-results** · MUST · rows — `toolResults(state): ToolResultView[]` is every `tool_result` in the conversation in order.

Example `reads/readers.jsonl#tool-results`:

```json
{
  "given": {
    "run": { "log": "agent-tool-call", "length": 15, "events": [] },
    "reader": "toolResults"
  },
  "answer": [
    {
      "callId": "call-1",
      "name": "weather",
      "isError": false,
      "text": "18C and sunny",
      "content": [{ "type": "text", "text": "18C and sunny" }]
    }
  ]
}
```

## readers.tool-result-view

<a id="readers.tool-result-view"></a>
**readers.tool-result-view** · MUST · rows — `ToolResultView = { callId; name; isError: boolean; text; content }`: `name` the tool the call named, `isError` `false` unless the block says `true`, `text` its `textOf`, `content` its blocks.

Example `reads/readers.jsonl#tool-results`:

```json
{
  "given": {
    "run": { "log": "agent-tool-call", "length": 15, "events": [] },
    "reader": "toolResults"
  },
  "answer": [
    {
      "callId": "call-1",
      "name": "weather",
      "isError": false,
      "text": "18C and sunny",
      "content": [{ "type": "text", "text": "18C and sunny" }]
    }
  ]
}
```

## readers.answers

<a id="readers.answers"></a>
**readers.answers** · MUST · rows — `answers(events): AnsweredGate[]` is every answered gate in a log in order.

<a id="readers.answers.keeps"></a>
**readers.answers.keeps** · MUST · rows — The `gates` view drops a gate once it clears, and `answers` keeps what was asked, the answer and who gave it (`principal`).

## readers.answered-gate

<a id="readers.answered-gate"></a>
**readers.answered-gate** · MUST · rows

Type: [`AnsweredGate`](../../EXPORTS.md)

## readers.total-usage

<a id="readers.total-usage"></a>
**readers.total-usage** · MUST · rows — `totalUsage(state): TokenUsage` is every `bySource` row summed.

## readers.tree-usage

<a id="readers.tree-usage"></a>
**readers.tree-usage** · MUST · rows — `treeUsage(state): SourceUsage[]` is what the run and every child that has ended spent, per source and model: its own `bySource` with each ended child's `usage` added, the children in the order spawned.

<a id="readers.tree-usage.root"></a>
**readers.tree-usage.root** · MUST · rows — A child's usage is its own tree's ([child.end.fields](child.md#child.end.fields)), so a tree is summed from its root's, never over every run of it.

## readers.report

<a id="readers.report"></a>
**readers.report** · MUST · rows

Type: [`runReport`](../../EXPORTS.md)

Example `reads/report.jsonl#`:

```json
{}
```

<a id="readers.report.shape"></a>
**readers.report.shape** · MUST · rows

Type: [`RunReport`](../../EXPORTS.md)

Example `reads/report.jsonl#`:

```json
{}
```

<a id="readers.report.output"></a>
**readers.report.output** · MUST · rows — `output` is the status view's output read from its ref (`undefined` unless the run completed).

<a id="readers.report.error"></a>
**readers.report.error** · MUST · rows — `error` is the status view's failure.

<a id="readers.report.reply"></a>
**readers.report.reply** · MUST · rows — `reply` is the state's `lastReply`.

<a id="readers.report.gates"></a>
**readers.report.gates** · MUST · rows — `gates` is `openGates(tree)`, `tree` being the run's tree (`RunStates.tree`; the run alone when not given).

<a id="readers.report.never-executor"></a>
**readers.report.never-executor** · MUST · rows — `runReport` never says `"executor"` itself.

Example `reads/report.jsonl#no-director-resolved-yet`:

```json
{
  "given": {
    "run": {
      "events": [
        {
          "v": 1,
          "runId": "run-2",
          "seq": 1,
          "id": "e1",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "executor-a", "lease": 1 },
          "kind": "run.started",
          "data": {
            "directorRef": "p",
            "trigger": { "type": "manual", "payload": null }
          }
        }
      ]
    }
  },
  "answer": {
    "runId": "run-2",
    "status": "running",
    "gates": [],
    "settled": false
  }
}
```

## readers.waiting-on

<a id="readers.waiting-on"></a>
**readers.waiting-on** · MUST · rows — `WaitingOn` is what a running run waits on, read in this order: The first case that applies answers.

| #   | key               | when                                                                                                                                     | answer                                                                  | example                                                     |
| --- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | `answer`          | `gates` is not empty                                                                                                                     | `"answer"`                                                              | `reads/report.jsonl#a-child-gate-in-the-tree`               |
| 2   | `child`           | a child has not ended and its own report (read over `tree`) is not settled, or `tree` does not hold it                                   | `"child"`                                                               | `reads/report.jsonl#a-child-still-working`                  |
| 3   | `input`           | it awaits a signal named for a module's input kind (`input.<module>:<name>`, read from the name's grammar alone: a workflow's `receive`) | `"input"`                                                               | `reads/report.jsonl#a-module-input-with-its-deadline-armed` |
| 4   | `message-awaited` | it awaits a signal named `input.message`                                                                                                 | `"message"`                                                             | `reads/report.jsonl#a-message-with-its-deadline-armed`      |
| 5   | `signal`          | it awaits any other signal                                                                                                               | `"signal"`                                                              | `reads/report.jsonl#a-signal-not-a-module-input`            |
| 6   | `settled-child`   | every child that has not ended is settled                                                                                                | what its first child that has not ended, in the order spawned, waits on | `reads/report.jsonl#waits-on-the-first-child-spawned`       |
| 7   | `timer`           | a timer has not fired                                                                                                                    | `"timer"`                                                               | `reads/report.jsonl#only-an-unfired-timer`                  |
| 8   | `message`         | it has none of those, no intent in flight and a resolved director (an agent with an open conversation)                                   | `"message"`                                                             |                                                             |

## readers.waiting-absent

<a id="readers.waiting-absent.ended"></a>
**readers.waiting-absent.ended** · MUST · rows — `waitingOn` is absent for a run that is not `running`.

<a id="readers.waiting-absent.working"></a>
**readers.waiting-absent.working** · MUST · rows — `waitingOn` is absent, where no earlier case of [readers.waiting-on](#readers.waiting-on) answers (a gate, a child, an await, a timer), while the run has an intent in flight or no `director.resolved` yet.

Example `reads/report.jsonl#no-director-resolved-yet`:

```json
{
  "given": {
    "run": {
      "events": [
        {
          "v": 1,
          "runId": "run-2",
          "seq": 1,
          "id": "e1",
          "at": "2026-11-24T10:00:00.000Z",
          "actor": { "executorId": "executor-a", "lease": 1 },
          "kind": "run.started",
          "data": {
            "directorRef": "p",
            "trigger": { "type": "manual", "payload": null }
          }
        }
      ]
    }
  },
  "answer": {
    "runId": "run-2",
    "status": "running",
    "gates": [],
    "settled": false
  }
}
```

<a id="readers.waiting-absent.queued"></a>
**readers.waiting-absent.queued** · MUST · rows — `waitingOn` is absent when `queued` says an input waits in the inbox for a run of the tree (a node that holds the inbox reads that with a `pull`, which removes nothing).

Why: a run just answered is not read as still waiting on the answer.

## readers.director-address

<a id="readers.director-address"></a>
**readers.director-address** · MUST · rows

Type: [`DirectorAddress`](../../EXPORTS.md)

Why: a ref served in one pool is unserved in another.

## readers.settled

<a id="readers.settled"></a>
**readers.settled** · MUST · rows — `isSettled(report): boolean` is whether a node's `run` returns with the report: the run is not `running`, or `waitingOn` is `"answer"`, `"input"`, `"signal"` or `"message"`, something only a caller can send.

Example `reads/settled.jsonl#running-on-executor`:

```json
{ "given": { "status": "running", "waitingOn": "executor" }, "answer": false }
```

Why: an answer, a module's input, a signal and a message are what only a caller can send.

<a id="readers.settled.timer-pending"></a>
**readers.settled.timer-pending** · MUST · rows — A report waiting on something only a caller can send is settled even while a timer of the run is also pending (a gate's or a receive's deadline).

<a id="readers.settled.not-executor"></a>
**readers.settled.not-executor** · MUST · rows — `"executor"` does not settle a report.

Example `reads/settled.jsonl#running-on-executor`:

```json
{ "given": { "status": "running", "waitingOn": "executor" }, "answer": false }
```
