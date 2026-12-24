// `flow.all` waits for several steps. Made from a list, that is one step
// for each item of it, however long the list turns out to be. At most
// `concurrency` of them run at once, and what they give comes in the
// list's order. `tolerate` says how many of them may fail, and each one
// that fails gives null.

import { tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const send = tool({
  name: "send",
  input: type({ channel: "string" }),
  run: ({ channel }) => {
    if (channel === "fax") throw new Error("no fax line");
    return `sent by ${channel}`;
  },
});

const notify = workflow({
  name: "notify",
  version: "1",
  input: type({ channels: "string[]" }),
  uses: [send],
  *run(flow, { channels }) {
    const sent = yield* flow.all(
      channels.map((channel) => flow.call(send, { channel })),
      { concurrency: 2, tolerate: 1 },
    );
    return { notify: sent };
  },
});

await using app = testRuntime();
const notified = await app.start(notify, { channels: ["email", "fax", "sms"] });
const { status, output } = await notified.settled();
console.log(status); // "completed"
console.log(output); // {"notify": ["sent by email", null, "sent by sms"]}
// The log knows each step by the tool's name and its place in the list.
const steps = Object.values((await notified.state()).steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(steps); // ["send completed", "send-2 failed", "send-3 completed"]
