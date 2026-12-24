// Two of a module's inputs race: the warehouse ships the order, or the
// customer withdraws it. A withdrawal is an input like any other, so a race
// of two `r.receive` waits for whichever comes first. The loser is
// cancelled: it stops waiting for its input, which the log records as
// `signal.abandoned`, and then `cancel.propagated` names the winner. A
// withdrawal that wins is refunded in a step of its own, whose `when` asks
// for the winner. This is not the same as ending the run itself:
// `run.cancel` (02-people-in-the-loop/05-cancel) stops everything and runs
// nothing more.

import { defineModule, type } from "@corbits-experimental/core";
import { is, or, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const Order = type({ orderId: "string" });
const shop = defineModule({
  name: "shop",
  ops: {
    charge: { input: Order, output: type({ chargeId: "string" }) },
    refund: {
      input: type({ chargeId: "string" }),
      output: type({ refundId: "string" }),
    },
  },
  inputs: { shipped: Order, withdrawn: Order },
});

type Order = typeof Order.infer;
const isThisOrder = (arrived: Order, order: Order) =>
  arrived.orderId === order.orderId;

const checkout = plan({ name: "checkout", input: Order }, (p) => {
  const charge = p.call("charge", shop.ops.charge, p.input);
  const outcome = p.race(
    "outcome",
    p.input,
    (r) => ({
      shipped: r.receive(shop.inputs.shipped, { where: isThisOrder }),
      withdrawn: r.receive(shop.inputs.withdrawn, { where: isThisOrder }),
    }),
    { after: [charge] },
  );
  const refund = p.call("refund", shop.ops.refund, charge, {
    when: is(outcome.winner, "withdrawn"),
  });
  return { winner: outcome.winner, refund: or(refund, null) };
});

await using app = testRuntime({
  adapters: {
    shop: shop.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch_1" } }),
      refund: () => ({ ok: true, output: { refundId: "re_1" } }),
    }),
  },
});

const kept = await app.start(checkout, { orderId: "A-1" });
await kept.push(shop.inputs.shipped({ orderId: "A-1" }, { id: "s1" }));
console.log(await kept.output()); // {"refund": null, "winner": "shipped"}
console.log((await kept.state()).steps["outcome-withdrawn"]?.phase); // "cancelled"

const sentBack = await app.start(checkout, { orderId: "A-2" });
await sentBack.push(shop.inputs.withdrawn({ orderId: "A-2" }, { id: "w2" }));
console.log(await sentBack.output()); // {"refund": {"refundId": "re_1"}, "winner": "withdrawn"}
const loser = (await sentBack.state()).steps["outcome-shipped"];
console.log([loser?.phase, loser?.by]); // ["cancelled", "outcome-withdrawn"]
