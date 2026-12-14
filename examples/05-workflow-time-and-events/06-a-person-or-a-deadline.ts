// `race` starts several steps, its racers, on the same input, and the
// first to settle wins. Here an editor is asked, and a day's wait is the
// deadline. The racer that loses is cancelled, and the log records
// `cancel.propagated` with the winner as `by`. The race completes with
// `{ winner, output }`, so the steps after it can branch on the winner with
// a `when`, as in 03-workflow-steps/06-a-branch. A deadline that should
// fail the step is `timeoutMs` instead (05-a-wait-and-a-deadline).

import {
  createLocalRuntime,
  defineTool,
  virtualTime,
} from "@corbits-experimental/core-local";
import {
  defineWorkflow,
  equals,
  from,
  literal,
  race,
  send,
  tool,
  wait,
} from "@corbits-experimental/core";

const askEditor = defineTool({
  name: "ask_editor",
  handler: (draft) => ({ pending: { request: draft } }),
});
const publish = defineTool({
  name: "publish",
  handler: ({ input }) => `published: ${String(input)}`,
});
const winnerIs = (racer: string) =>
  equals(from("steps.answer.output.winner"), literal(racer));

const launch = defineWorkflow({
  id: "launch",
  steps: {
    answer: race({
      approved: tool("ask_editor"),
      expired: wait({ forMs: 86_400_000 }),
    }),
    publish: tool("publish", {
      input: from("input"),
      when: winnerIs("approved"),
    }),
    nudge: send("editor@example.com", {
      subject: "Still waiting",
      input: from("input"),
      when: winnerIs("expired"),
    }),
  },
  output: from("steps.answer.output.winner"),
});

await using runtime = createLocalRuntime({
  tools: [askEditor, publish],
  ...virtualTime("2026-03-02T09:00:00Z"),
});

const asked = await runtime.run(launch, { input: "Boil water with sunshine." });
console.log(asked.waitingOn); // "answer"
await runtime.answer(asked.gates[0], { content: "Ship it.", principal: "pat" });
const shipped = await runtime.run(asked.runId);
console.log(shipped.output); // "approved"
console.log(shipped.state.steps["answer-expired"]?.phase); // "cancelled"

// When nobody answers, the editor's racer loses, and its question is
// cleared with it.
const { runId: unansweredRunId } = await runtime.run(launch, {
  input: "Boil water with sunshine.",
});
const cancellations = [];
for await (const event of runtime.watch(unansweredRunId)) {
  if (event.kind === "cancel.propagated") cancellations.push(event.data);
}
console.log(cancellations); // [{"stepId": "answer-approved", "by": "answer-expired"}]
const expired = await runtime.run(unansweredRunId);
console.log(expired.output); // "expired"
console.log(
  ["publish", "nudge"].map((stepId) => expired.state.steps[stepId]?.phase),
); // ["skipped", "completed"]
console.log(expired.gates); // []
