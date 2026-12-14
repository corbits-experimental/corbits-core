// A failure handed on by `onFailure` counts as handled, so the run goes on
// and can complete. Sometimes the step that takes the failure only cleans
// up, and the work must still fail. Here a declined card must release the
// stock the order reserved, and the order must not complete. For that the
// charge names its cleanup with `compensate` instead. The cleanup runs, and
// then the run fails with the charge's own error, its message and code
// unchanged, so a parent workflow that runs this order sees the same code.
// When the card is paid, the release has no error to read, so it is
// skipped.

import {
  defineTool,
  runLocal,
  type RunLocalResult,
} from "@corbits-experimental/core-local";
import { defineWorkflow, from, tool } from "@corbits-experimental/core";
import { type } from "arktype";

const reserve = defineTool({ name: "reserve", handler: () => "held" });
const charge = defineTool({
  name: "charge",
  input: type({ cents: "number" }),
  handler: ({ cents }) => {
    if (cents > 10_000) throw new Error("card declined");
    return { chargeId: "ch_1" };
  },
});
const release = defineTool({ name: "release", handler: () => "released" });

const order = defineWorkflow({
  id: "order",
  steps: {
    reserve: tool("reserve"),
    charge: tool("charge", {
      after: ["reserve"],
      input: from("input"),
      compensate: "release",
    }),
    release: tool("release", { input: from("steps.charge.error") }),
  },
  // Every order that completes was charged, so no `firstOf` is needed.
  output: from("steps.charge.output"),
});
const tools = [reserve, charge, release];
const stepPhases = (orderRun: RunLocalResult): string[] =>
  Object.values(orderRun.state.steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );

const declined = await runLocal(order, { input: { cents: 40_000 }, tools });
console.log(stepPhases(declined)); // ["reserve completed", "charge routed", "release completed"]
console.log(declined.status); // "failed"
console.log(declined.error); // {"message":"step charge: tool charge answered with an error: card declined","code":"tool-error"}

const paid = await runLocal(order, { input: { cents: 4000 }, tools });
console.log(stepPhases(paid)); // ["reserve completed", "charge completed", "release skipped"]
console.log(paid.output); // {"chargeId":"ch_1"}
