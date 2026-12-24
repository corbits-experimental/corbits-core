// A branch is an `if` with an `else`. Here the amount decides which way a
// refund goes: a small one is paid by a tool, and a large one is read by an
// agent first. Each arm may have as many steps as it needs, and the code
// after the arms runs whichever was taken. Only the steps of that arm are
// in the log.

import { agent, tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Decide whether the refund you are given should be paid.",
});
const refund = tool({
  name: "refund",
  input: type({ order: "string", amount: "number" }),
  run: ({ order, amount }) => ({ order, refunded: amount }),
});

const refunds = workflow({
  name: "refunds",
  version: "1",
  input: type({ order: "string", amount: "number" }),
  uses: [reviewer, refund],
  *run(flow, claim) {
    let outcome: string;
    if (claim.amount <= 50) {
      const { refunded } = yield* flow.call(refund, claim);
      outcome = `Refunded ${refunded}.`;
    } else {
      const verdict = yield* flow.child(reviewer, claim);
      outcome = `Reviewed: ${verdict}`;
    }
    return `Dear customer: ${outcome}`;
  },
});

await using app = testRuntime({
  replies: ["Pay it: the kettle arrived broken."],
});

const smallClaim = await app.start(refunds, { order: "A-1", amount: 20 });
console.log(await smallClaim.output()); // "Dear customer: Refunded 20."
console.log(Object.keys((await smallClaim.state()).steps)); // ["refund"]

const largeClaim = await app.start(refunds, { order: "A-2", amount: 500 });
console.log(await largeClaim.output()); // "Dear customer: Reviewed: Pay it: the kettle arrived broken."
console.log(Object.keys((await largeClaim.state()).steps)); // ["reviewer"]
