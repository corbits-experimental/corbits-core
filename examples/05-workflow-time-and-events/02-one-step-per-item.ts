// `map` runs one step for each item of a list that is known only when the
// run starts. Each item gets a step of its own, named `<map id>-<index>`,
// and at most `concurrency` of them run at once. The map's output is their
// outputs in the list's order. `tolerate` says how many of them may fail,
// and each one that fails reads null.

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import { defineWorkflow, from, map, tool } from "@corbits-experimental/core";
import { type } from "arktype";

const sendNotice = defineTool({
  name: "send",
  input: type({ input: "string" }),
  handler: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `sent by ${input}`;
  },
});

const workflow = defineWorkflow({
  id: "notify",
  steps: {
    // An item that is not an object reaches the tool as `{ input }`.
    notify: map(tool("send"), {
      input: from("input.channels"),
      concurrency: 2,
      tolerate: 1,
    }),
  },
});

const result = await runLocal(workflow, {
  input: { channels: ["email", "fax", "sms"] },
  tools: [sendNotice],
});

console.log(result.status); // "completed"
console.log(result.output); // {"notify": ["sent by email", null, "sent by sms"]}
const itemSteps = Object.values(result.state.steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(itemSteps); // ["notify completed", "notify-0 completed", "notify-1 failed", "notify-2 completed"]
