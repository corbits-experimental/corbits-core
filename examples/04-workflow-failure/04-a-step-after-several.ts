// A step comes after every step it reads and every step in its `after`,
// and it waits until all of them have settled. Then it runs only if what it
// reads has a value, none of the steps in its `after` was lost to a
// failure, and at least one of them completed. Otherwise it is skipped.
// This is how an order never ships unpaid. `ship` comes after the packing
// and the charge. A declined card hands the charge's failure to
// `apologize`, so the charge is lost, and the shipping is skipped `by` the
// charge.

import {
  defineTool,
  runLocal,
  type RunLocalResult,
} from "@corbits-experimental/core-local";
import { ofKind } from "@corbits-experimental/core-protocol";
import {
  defineWorkflow,
  from,
  merge,
  tool,
  type WorkflowStep,
} from "@corbits-experimental/core";
import { type } from "arktype";

const pack = defineTool({ name: "pack", handler: () => "packed" });
const charge = defineTool({
  name: "charge",
  input: type({ cents: "number" }),
  handler: ({ cents }) => {
    if (cents > 10_000) throw new Error("card declined");
    return { chargeId: "ch_1" };
  },
});
const ship = defineTool({ name: "ship", handler: (order) => order });
const receipt = defineTool({ name: "receipt", handler: (paid) => paid });
const apologize = defineTool({ name: "apologize", handler: () => "sorry" });
const tools = [pack, charge, ship, receipt, apologize];

const defineOrder = (shippingSteps: Record<string, WorkflowStep>) =>
  defineWorkflow({
    id: "order",
    steps: {
      pack: tool("pack"),
      charge: tool("charge", {
        after: ["pack"],
        input: from("input"),
        onFailure: "apologize",
      }),
      apologize: tool("apologize", {
        input: from("steps.charge.error.message"),
      }),
      ...shippingSteps,
    },
  });
const stepPhases = (orderRun: RunLocalResult): string[] =>
  Object.values(orderRun.state.steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );
const skippedSteps = (orderRun: RunLocalResult): unknown[] =>
  ofKind(orderRun.events, "step.skipped").map((event) => event.data);
const declinedCard = { input: { cents: 40_000 }, tools };

const shipsAfterCharge = defineOrder({
  ship: tool("ship", { after: ["pack", "charge"], input: from("input") }),
});
const unpaid = await runLocal(shipsAfterCharge, declinedCard);
console.log(stepPhases(unpaid)); // ["pack completed", "charge routed", "apologize completed", "ship skipped"]
console.log(skippedSteps(unpaid)); // [{"stepId": "ship", "by": "charge"}]

// A skip passes down the line. The receipt reads the charge, so the charge
// skips it. The shipping comes after the receipt, so the receipt skips it.
const shipsAfterReceipt = defineOrder({
  receipt: tool("receipt", { input: from("steps.charge.output") }),
  ship: tool("ship", { after: ["pack", "receipt"], input: from("input") }),
});
console.log(skippedSteps(await runLocal(shipsAfterReceipt, declinedCard))); // [{"stepId": "receipt", "by": "charge"}, {"stepId": "ship", "by": "receipt"}]

// This shipping reads the charge's output, so it needs the charge and
// ships only once the card is paid. `merge` joins the objects its operands
// read into one object; a later key wins.
const shipsWithCharge = defineOrder({
  ship: tool("ship", {
    after: ["pack"],
    input: merge(from("input"), from("steps.charge.output")),
  }),
});
const paid = await runLocal(shipsWithCharge, { input: { cents: 4000 }, tools });
console.log(paid.output); // {"charge": {"chargeId": "ch_1"}, "pack": "packed", "ship": {"cents": 4000, "chargeId": "ch_1"}}
console.log(skippedSteps(paid)); // [{"stepId": "apologize", "by": "charge"}]
