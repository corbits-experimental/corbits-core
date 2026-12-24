// In a plan, the step that may fail names its cleanup. A failure handed on
// by `onFailure` counts as handled, so the run can complete. With
// `compensate` the named step runs too, and then the run fails with the
// failed step's own error. When the card is paid, the release has no
// failure to read, so it is skipped.

import { Failed, tool, type, type Run } from "@corbits-experimental/core";
import { failureOf, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const reserve = tool({ name: "reserve", run: () => "held" });
const release = tool({ name: "release", run: () => "released" });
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

const order = plan({ name: "order", input: type({ cents: "number" }) }, (p) => {
  const held = p.call("reserve", reserve, {});
  const paid = p.call("charge", charge, p.input, {
    after: [held],
    compensate: "release",
  });
  p.call("release", release, failureOf(paid));
  // Every order that completes was charged, so no `or` is needed.
  return paid;
});
const stepPhases = async (orderRun: Run): Promise<string[]> =>
  Object.values((await orderRun.state()).steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );

await using app = testRuntime();

const declined = await app.start(order, { cents: 40_000 });
const { status, error } = await declined.settled();
console.log(await stepPhases(declined)); // ["reserve completed", "charge routed", "release completed"]
console.log(status); // "failed"
// A plan keeps the message of what the tool threw, and not its code.
console.log(error?.code, error?.message); // "tool-error step charge: tool charge answered with an error: card declined"

const paid = await app.start(order, { cents: 4000 });
console.log(await paid.output()); // {"chargeId": "ch_1"}
console.log(await stepPhases(paid)); // ["reserve completed", "charge completed", "release skipped"]
