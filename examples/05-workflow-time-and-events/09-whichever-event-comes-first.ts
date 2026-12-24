// Two of a module's inputs race: the warehouse ships the order, or the
// customer withdraws it. A withdrawal is an input like any other, so a race
// of two `flow.receive` waits for whichever comes first. The loser is
// cancelled: it stops waiting for its input, which the log records as
// `signal.abandoned`, and then `cancel.propagated` names the winner. A
// withdrawal that wins is refunded. This is not the same as ending the run
// itself: `run.cancel` (02-people-in-the-loop/05-cancel) stops everything
// and runs nothing more.

import { defineModule, type, workflow } from "@corbits-experimental/core";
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

const checkout = workflow({
  name: "checkout",
  version: "1",
  input: Order,
  uses: [shop],
  *run(flow, order) {
    const isThisOrder = (arrived: typeof Order.infer) =>
      arrived.orderId === order.orderId;
    const charge = yield* flow.call(shop.ops.charge, order);
    const { winner } = yield* flow.race({
      shipped: flow.receive(shop.inputs.shipped, { where: isThisOrder }),
      withdrawn: flow.receive(shop.inputs.withdrawn, { where: isThisOrder }),
    });
    if (winner === "shipped") return { winner, refund: null };
    return { winner, refund: yield* flow.call(shop.ops.refund, charge) };
  },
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
console.log(await kept.output()); // {"winner": "shipped", "refund": null}
console.log((await kept.state()).steps["withdrawn"]?.phase); // "cancelled"

const sentBack = await app.start(checkout, { orderId: "A-2" });
await sentBack.push(shop.inputs.withdrawn({ orderId: "A-2" }, { id: "w2" }));
console.log(await sentBack.output()); // {"winner": "withdrawn", "refund": {"refundId": "re_1"}}
const loser = (await sentBack.state()).steps["shipped"];
console.log([loser?.phase, loser?.by]); // ["cancelled", "withdrawn"]
