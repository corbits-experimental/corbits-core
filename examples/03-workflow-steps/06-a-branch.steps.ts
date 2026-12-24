// In a plan, a branch is one step that decides, and a `when` at the head of
// each arm. The arm not taken is skipped. So is every later step on that
// arm, and each of those records `by`: the skipped step it comes after.
// Where the arms meet again, a step reads them through `or`, which takes
// the first and, where that was skipped, the second. So that step runs on
// whichever arm ran.

import { agent, ofKind, tool, type } from "@corbits-experimental/core";
import { is, or, plan } from "@corbits-experimental/core/plan";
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

const refunds = plan(
  { name: "refunds", input: type({ order: "string", amount: "number" }) },
  (p) => {
    const route = p.compute("route", p.input, ({ amount }) =>
      amount <= 50 ? "pay" : "review",
    );
    const pay = p.call("pay", refund, p.input, { when: is(route, "pay") });
    const paid = p.compute(
      "paid",
      pay,
      ({ refunded }) => `Refunded ${refunded}.`,
    );
    const review = p.run("review", reviewer, p.input, {
      when: is(route, "review"),
    });
    const reviewed = p.compute(
      "reviewed",
      review,
      (verdict) => `Reviewed: ${verdict}`,
    );
    return p.compute(
      "reply",
      or(paid, reviewed),
      (outcome) => `Dear customer: ${outcome}`,
    );
  },
);

await using app = testRuntime({
  replies: ["Pay it: the kettle arrived broken."],
});

const smallClaim = await app.start(refunds, { order: "A-1", amount: 20 });
console.log(await smallClaim.output()); // "Dear customer: Refunded 20."
const skippedSteps = ofKind(await smallClaim.log(), "step.skipped");
console.log(skippedSteps.map((event) => event.data)); // [{"stepId": "review"}, {"stepId": "reviewed", "by": "review"}]

const largeClaim = await app.start(refunds, { order: "A-2", amount: 500 });
console.log(await largeClaim.output()); // "Dear customer: Reviewed: Pay it: the kettle arrived broken."
const stepPhases = Object.values((await largeClaim.state()).steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(stepPhases); // ["route completed", "pay skipped", "review completed", "paid skipped", "reviewed completed", "reply completed"]
