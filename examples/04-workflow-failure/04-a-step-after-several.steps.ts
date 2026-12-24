// In a plan, a step comes after every step it reads and every step in its
// `after`, and it waits until all of them have settled. Then it runs only
// if what it reads has a value, none of the steps in its `after` was lost
// to a failure, and at least one of them completed. Otherwise it is
// skipped. This is how an order never ships unpaid. `ship` comes after the
// packing and the charge. A declined card hands the charge's failure to
// `apologize`, so the charge is lost, and the shipping is skipped `by` the
// charge.

import {
  Failed,
  ofKind,
  tool,
  type,
  type Run,
} from "@corbits-experimental/core";
import {
  failureOf,
  merged,
  plan,
  type Plan,
} from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const Order = type({ cents: "number" });
const pack = tool({ name: "pack", run: () => "packed" });
const charge = tool({
  name: "charge",
  input: Order,
  run: ({ cents }) => {
    if (cents > 10_000) {
      throw new Failed({ code: "declined", message: "card declined" });
    }
    return { chargeId: "ch_1" };
  },
});
const ship = tool({ name: "ship", run: (order) => order });
const receipt = tool({ name: "receipt", run: (paid) => paid });
const apologize = tool({ name: "apologize", run: () => "sorry" });

// Steps that several plans share are written by a function that takes `p`.
const packAndCharge = (p: Plan<typeof Order.infer>) => {
  const packed = p.call("pack", pack, {});
  const paid = p.call("charge", charge, p.input, {
    after: [packed],
    onFailure: "apologize",
  });
  p.call("apologize", apologize, { why: failureOf(paid).message });
  return { packed, paid };
};
const stepPhases = async (orderRun: Run): Promise<string[]> =>
  Object.values((await orderRun.state()).steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );
const skippedSteps = async (orderRun: Run): Promise<unknown[]> =>
  ofKind(await orderRun.log(), "step.skipped").map((event) => event.data);

await using app = testRuntime();
const declinedCard = { cents: 40_000 };

const shipsAfterCharge = plan({ name: "order", input: Order }, (p) => {
  const { packed, paid } = packAndCharge(p);
  p.call("ship", ship, p.input, { after: [packed, paid] });
});
const unpaid = await app.start(shipsAfterCharge, declinedCard);
await unpaid.settled();
console.log(await stepPhases(unpaid)); // ["pack completed", "charge routed", "apologize completed", "ship skipped"]
console.log(await skippedSteps(unpaid)); // [{"stepId": "ship", "by": "charge"}]

// A skip passes down the line. The receipt reads the charge, so the charge
// skips it. The shipping comes after the receipt, so the receipt skips it.
const shipsAfterReceipt = plan({ name: "order", input: Order }, (p) => {
  const { packed, paid } = packAndCharge(p);
  const sent = p.call("receipt", receipt, paid);
  p.call("ship", ship, p.input, { after: [packed, sent] });
});
const noReceipt = await app.start(shipsAfterReceipt, declinedCard);
await noReceipt.settled();
console.log(await skippedSteps(noReceipt)); // [{"stepId": "receipt", "by": "charge"}, {"stepId": "ship", "by": "receipt"}]

// This shipping reads the charge's output, so it needs the charge and
// ships only once the card is paid. `merged` joins two objects into one; a
// later key wins.
const shipsWithCharge = plan({ name: "order", input: Order }, (p) => {
  const { packed, paid } = packAndCharge(p);
  p.call("ship", ship, merged(p.input, paid), { after: [packed] });
});
const paid = await app.start(shipsWithCharge, { cents: 4000 });
console.log(await paid.output()); // {"charge": {"chargeId": "ch_1"}, "pack": "packed", "ship": {"cents": 4000, "chargeId": "ch_1"}}
console.log(await skippedSteps(paid)); // [{"stepId": "apologize", "by": "charge"}]
