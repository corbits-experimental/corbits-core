// A branch is one step that decides, and a `when` at the head of each arm.
// Here a compute step decides which way a refund goes, and each arm starts
// with a `when` that reads that decision. The arm not taken is skipped. So
// is every later step on that arm, and each of those records `by`: the
// skipped step it comes after. Where the arms meet again, a step reads them
// through `firstOf`, which takes the first of its operands that has a
// value. So that step runs on whichever arm ran.

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import { ofKind } from "@corbits-experimental/core-protocol";
import {
  compute,
  defineAgent,
  defineWorkflow,
  equals,
  firstOf,
  from,
  literal,
  run,
  tool,
} from "@corbits-experimental/core";
import { type } from "arktype";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Decide whether the refund you are given should be paid.",
});
const refund = defineTool({
  name: "refund",
  input: type({ order: "string", amount: "number" }),
  handler: ({ order, amount }) => ({ order, refunded: amount }),
});

const routeClaim = (claim: { amount: number }): string =>
  claim.amount <= 50 ? "pay" : "review";
const routeIs = (arm: string) =>
  equals(from("steps.route.output"), literal(arm));

const workflow = defineWorkflow({
  id: "refunds",
  steps: {
    route: compute(routeClaim),
    pay: tool("refund", { input: from("input"), when: routeIs("pay") }),
    paid: compute(
      (payment: { refunded: number }) =>
        `Refunded ${String(payment.refunded)}.`,
      { after: ["pay"] },
    ),
    review: run(reviewer, { input: from("input"), when: routeIs("review") }),
    reviewed: compute((verdict: string) => `Reviewed: ${verdict}`, {
      after: ["review"],
    }),
    reply: compute((outcome: string) => `Dear customer: ${outcome}`, {
      input: firstOf(from("steps.paid.output"), from("steps.reviewed.output")),
    }),
  },
  output: from("steps.reply.output"),
});

const smallClaim = await runLocal(workflow, {
  input: { order: "A-1", amount: 20 },
  tools: [refund],
});
console.log(smallClaim.output); // "Dear customer: Refunded 20."
const skippedSteps = ofKind(smallClaim.events, "step.skipped").map(
  (event) => event.data,
);
console.log(skippedSteps); // [{"stepId": "review"}, {"stepId": "reviewed", "by": "review"}]

const largeClaim = await runLocal(workflow, {
  input: { order: "A-2", amount: 500 },
  script: ["Pay it: the kettle arrived broken."],
  tools: [refund],
});
console.log(largeClaim.output); // "Dear customer: Reviewed: Pay it: the kettle arrived broken."
const stepPhases = Object.values(largeClaim.state.steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(stepPhases); // ["route completed", "pay skipped", "review completed", "paid skipped", "reviewed completed", "reply completed"]
