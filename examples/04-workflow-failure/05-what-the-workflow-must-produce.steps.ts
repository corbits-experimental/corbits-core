// In a plan, a skipped step is not a failure, so a plan whose steps were
// skipped still completes. A free order skips its charge, because of the
// charge's `when`, and so it skips the shipping that reads the charge. It
// completes having shipped nothing. What the plan returns says what it must
// produce. If that has no value once the work has ended, the run fails with
// the code "invalid-output", and the message names the step that was
// skipped and what skipped it.

import { tool, type } from "@corbits-experimental/core";
import { is, plan, type Plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const Order = type({ cents: "number", free: "boolean" });
const charge = tool({
  name: "charge",
  input: Order,
  run: () => ({ chargeId: "ch_1" }),
});
const ship = tool({
  name: "ship",
  input: type({ chargeId: "string" }),
  run: (paid) => paid,
});

const chargeAndShip = (p: Plan<typeof Order.infer>) => {
  const paid = p.call("charge", charge, p.input, {
    when: is(p.input.free, false),
  });
  return p.call("ship", ship, paid);
};
const withoutOutput = plan({ name: "order", input: Order }, (p) => {
  chargeAndShip(p);
});
const withOutput = plan({ name: "order", input: Order }, (p) =>
  chargeAndShip(p),
);

await using app = testRuntime();
const freeOrder = { cents: 0, free: true };

const shippedNothing = await app.start(withoutOutput, freeOrder);
const nothing = await shippedNothing.settled();
console.log(nothing.status, nothing.output); // "completed {}"

const failed = await app.start(withOutput, freeOrder);
const { status, error } = await failed.settled();
console.log(status, error?.code); // "failed invalid-output"
console.log(error?.message); // "workflow order: its output did not resolve: no output in steps.ship.output: ship was skipped by charge"

const paid = await app.start(withOutput, { cents: 4000, free: false });
console.log(await paid.output()); // {"chargeId": "ch_1"}
