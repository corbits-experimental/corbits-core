// A workflow sends a message to someone outside it with a tool, because a
// message is one more thing it does in the world. Here the tool only keeps
// what it is given; one that calls a mail service would deliver it. The
// message is sent when the refund has failed. It says which order it was,
// from the workflow's input, and why it failed, from the error.

import {
  Failed,
  isFailed,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const refund = tool({
  name: "refund",
  input: type({ order: "string", amount: "number" }),
  run: () => {
    throw new Failed({ code: "expired", message: "card expired" });
  },
});
const sent: object[] = [];
const send = tool({
  name: "send",
  input: type({ to: "string", subject: "string", payload: "object" }),
  run: (message) => void sent.push(message),
});

const refunding = workflow({
  name: "refund",
  version: "1",
  input: type({ order: "string", amount: "number" }),
  uses: [refund, send],
  *run(flow, { order, amount }) {
    try {
      yield* flow.call(refund, { order, amount });
    } catch (error) {
      if (!isFailed(error, "expired")) throw error;
      yield* flow.call(send, {
        to: "ops@example.com",
        subject: "Refund failed",
        payload: { order, why: error.message },
      });
    }
  },
});

await using app = testRuntime();
const run = await app.start(refunding, { order: "A-1042", amount: 30 });

console.log((await run.settled()).status); // "completed"
console.log(sent); // [{"to": "ops@example.com", "subject": "Refund failed", "payload": {"order": "A-1042", "why": "card expired"}}]
