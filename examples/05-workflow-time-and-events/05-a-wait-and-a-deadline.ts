// Time in a workflow. A `wait` step completes when its time comes: `ms`
// after it starts, or at the time that `until` reads. `timeoutMs` gives a
// step a deadline. Past the deadline, what the step waits on is released
// and the step fails with code "timeout". Both work with timers. Here
// `virtualTime` stands in for the clock, so a day passes at once. To treat
// a deadline as an outcome and not as a failure, race it
// (06-a-person-or-a-deadline).

import {
  createLocalRuntime,
  defineTool,
  virtualTime,
} from "@corbits-experimental/core-local";
import { defineWorkflow, from, tool, wait } from "@corbits-experimental/core";

const askEditor = defineTool({
  name: "ask_editor",
  handler: () => ({ pending: { request: "Publish this?" } }),
});

const workflow = defineWorkflow({
  id: "launch",
  steps: {
    waitUntilAskAt: wait({ until: from("input.askAt") }),
    approve: tool("ask_editor", {
      after: ["waitUntilAskAt"],
      timeoutMs: 86_400_000,
    }),
  },
});

await using runtime = createLocalRuntime({
  tools: [askEditor],
  ...virtualTime("2026-03-02T09:00:00Z"),
});
// `run` returns once the editor is asked, because the answer may come at
// any time before the deadline.
const waiting = await runtime.run(workflow, {
  input: { draft: "Boil water with sunshine.", askAt: "2026-03-02T10:00:00Z" },
});
console.log(waiting.waitingOn); // "answer"

// Nobody answers. The deadline fires on its own and fails the run, so
// watching the log until it ends waits for that.
for await (const event of runtime.watch(waiting.runId)) void event;
const result = await runtime.run(waiting.runId);
console.log(result.status); // "failed"
console.log(result.error?.code); // "timeout"
console.log([result.state.status.startedAt, result.state.status.endedAt]); // ["2026-03-02T09:00:00.000Z", "2026-03-03T10:00:00.000Z"]
// The deadline cleared the gate: nobody can answer it now.
console.log(result.gates); // []
