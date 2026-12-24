// `p.each` is one step that stands for many: it calls a tool, or runs a
// child, for each item of a list that is known only when the run starts.
// Each item gets a step of its own, named `<id>-<index>`, and at most
// `concurrency` of them run at once. The step gives what they gave, in the
// list's order. `tolerate` says how many of them may fail, and each one
// that fails reads null.

import { tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const send = tool({
  name: "send",
  input: type({ input: "string" }),
  run: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `sent by ${input}`;
  },
});

const notify = plan(
  { name: "notify", input: type({ channels: "string[]" }) },
  (p) => ({
    // An item that is not an object reaches the tool as `{ input }`.
    notify: p.each("notify", p.input.channels, send, {
      concurrency: 2,
      tolerate: 1,
    }),
  }),
);

await using app = testRuntime();
const notified = await app.start(notify, { channels: ["email", "fax", "sms"] });
const { status, output } = await notified.settled();
console.log(status); // "completed"
console.log(output); // {"notify": ["sent by email", null, "sent by sms"]}
const steps = Object.values((await notified.state()).steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(steps); // ["notify completed", "notify-0 completed", "notify-1 failed", "notify-2 completed"]
