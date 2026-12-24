// A step comes after every step written above it, and it runs only if the
// function gets that far. This is how an order never ships unpaid: `ship`
// stands after the packing and the charge, in the same `try`. When the card
// is declined, the charge throws, the function goes on in `catch`, and it
// never comes to the lines between. The receipt and the shipping need no
// condition of their own.

import {
  Failed,
  isFailed,
  tool,
  type,
  workflow,
  type Run,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const pack = tool({ name: "pack", run: () => "packed" });
const charge = tool({
  name: "charge",
  input: type({ cents: "number" }),
  run: ({ cents }) => {
    if (cents > 10_000) {
      throw new Failed({ code: "declined", message: "card declined" });
    }
    return { chargeId: "ch_1" };
  },
});
const Paid = type({ cents: "number", chargeId: "string" });
const receipt = tool({ name: "receipt", input: Paid, run: (paid) => paid });
const ship = tool({ name: "ship", input: Paid, run: (paid) => paid });
const apologize = tool({
  name: "apologize",
  input: type({ why: "string" }),
  run: () => "sorry",
});

const order = workflow({
  name: "order",
  version: "1",
  input: type({ cents: "number" }),
  uses: [pack, charge, receipt, ship, apologize],
  *run(flow, { cents }) {
    const packed = yield* flow.call(pack, {});
    try {
      const { chargeId } = yield* flow.call(charge, { cents });
      yield* flow.call(receipt, { cents, chargeId });
      const shipped = yield* flow.call(ship, { cents, chargeId });
      return { pack: packed, charge: { chargeId }, ship: shipped };
    } catch (error) {
      if (!isFailed(error, "declined")) throw error;
      const sorry = yield* flow.call(apologize, { why: error.message });
      return { pack: packed, apologize: sorry };
    }
  },
});
const stepPhases = async (orderRun: Run): Promise<string[]> =>
  Object.values((await orderRun.state()).steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );

await using app = testRuntime();

const unpaid = await app.start(order, { cents: 40_000 });
console.log(await unpaid.output()); // {"pack": "packed", "apologize": "sorry"}
console.log(await stepPhases(unpaid)); // ["pack completed", "charge failed", "apologize completed"]

const paid = await app.start(order, { cents: 4000 });
console.log(await paid.output()); // {"pack": "packed", "charge": {"chargeId": "ch_1"}, "ship": {"cents": 4000, "chargeId": "ch_1"}}
console.log(await stepPhases(paid)); // ["pack completed", "charge completed", "receipt completed", "ship completed"]
