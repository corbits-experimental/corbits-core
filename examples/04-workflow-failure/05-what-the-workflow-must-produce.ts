// A skipped step is not a failure, so a workflow whose steps were skipped
// still completes. A free order skips its charge, because of the charge's
// `when`, and so it skips the shipping that reads the charge. It completes
// having shipped nothing. A declared `output` says what the workflow must
// produce. If the output has no value once the work has ended, the run
// fails with code "invalid-output", and the message names the step that was
// skipped and what skipped it.

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import {
  defineWorkflow,
  equals,
  from,
  literal,
  tool,
} from "@corbits-experimental/core";
import { type } from "arktype";

const charge = defineTool({
  name: "charge",
  input: type({ cents: "number", free: "boolean" }),
  handler: () => ({ chargeId: "ch_1" }),
});
const ship = defineTool({ name: "ship", handler: (paid) => paid });
const tools = [charge, ship];

const orderSteps = {
  charge: tool("charge", {
    input: from("input"),
    when: equals(from("input.free"), literal(false)),
  }),
  ship: tool("ship", { input: from("steps.charge.output") }),
};
const freeOrder = { input: { cents: 0, free: true }, tools };

const withoutOutput = defineWorkflow({ id: "order", steps: orderSteps });
const shippedNothing = await runLocal(withoutOutput, freeOrder);
console.log(shippedNothing.status, shippedNothing.output); // "completed {}"

const withOutput = defineWorkflow({
  id: "order",
  steps: orderSteps,
  output: from("steps.ship.output"),
});
const failed = await runLocal(withOutput, freeOrder);
console.log(failed.status, failed.error?.code); // "failed invalid-output"
console.log(failed.error?.message); // "workflow order: its output did not resolve: no output in steps.ship.output: ship was skipped by charge"

const paid = await runLocal(withOutput, {
  input: { cents: 4000, free: false },
  tools,
});
console.log(paid.output); // {"chargeId": "ch_1"}
