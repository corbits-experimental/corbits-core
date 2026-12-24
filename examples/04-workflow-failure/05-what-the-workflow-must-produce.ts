// A function that comes to its end without a `return` has not failed, so
// its run completes. Here a free order is not charged, and nobody thought
// of shipping it: the run completes having shipped nothing, and gives null.
// A declared `output` says what the workflow must produce. Then the editor
// refuses a function with a way out that does not produce it. If the
// function is run all the same, the run fails with the code
// "invalid-output".

import { tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const Order = type({ cents: "number", free: "boolean" });
const Charge = type({ chargeId: "string" });
const charge = tool({
  name: "charge",
  input: Order,
  run: () => ({ chargeId: "ch_1" }),
});
const ship = tool({ name: "ship", input: Charge, run: (paid) => paid });

const withoutOutput = workflow({
  name: "order",
  version: "1",
  input: Order,
  uses: [charge, ship],
  *run(flow, order) {
    if (!order.free) {
      const paid = yield* flow.call(charge, order);
      return yield* flow.call(ship, paid);
    }
  },
});
const withOutput = workflow({
  name: "order",
  version: "2",
  input: Order,
  output: Charge,
  uses: [charge, ship],
  // @ts-expect-error: a free order gives undefined, which is no charge.
  *run(flow, order) {
    if (!order.free) {
      const paid = yield* flow.call(charge, order);
      return yield* flow.call(ship, paid);
    }
  },
});

await using app = testRuntime();
const freeOrder = { cents: 0, free: true };

const shippedNothing = await app.start(withoutOutput, freeOrder);
const nothing = await shippedNothing.settled();
console.log(nothing.status, nothing.output); // "completed null"

const failed = await app.start(withOutput, freeOrder);
const { status, error } = await failed.settled();
console.log(status, error?.code); // "failed invalid-output"
console.log(error?.message); // "the output of order: must be an object (was null)"

const paid = await app.start(withOutput, { cents: 4000, free: false });
console.log(await paid.output()); // {"chargeId": "ch_1"}
