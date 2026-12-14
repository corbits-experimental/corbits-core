// Two of a module's inputs race: the warehouse ships the order, or the
// customer withdraws it. A withdrawal is an input like any other, so a race
// of two `receive` steps waits for whichever comes first. The loser is
// cancelled: it stops waiting for its input, which the log records as
// `signal.abandoned`, and then `cancel.propagated` names the winner. A
// withdrawal that wins is refunded on its own arm, chosen by the race's
// `winner`. This is not the same as cancelling the run itself
// (02-people-in-the-loop/05-cancel), which stops everything and runs
// nothing more.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import {
  call,
  defineWorkflow,
  equals,
  firstOf,
  from,
  literal,
  object,
  race,
  receive,
} from "@corbits-experimental/core";
import { type } from "arktype";

const orderId = type({ orderId: "string" });
const shop = defineModule({
  name: "shop",
  ops: {
    charge: { input: orderId, output: type({ chargeId: "string" }) },
    refund: {
      input: type({ chargeId: "string" }),
      output: type({ refundId: "string" }),
    },
  },
  inputs: { shipped: orderId, withdrawn: orderId },
});

const isThisOrder = (
  arrived: { orderId: string },
  input: { orderId: string },
) => arrived.orderId === input.orderId;
const winnerIs = (racer: string) =>
  equals(from("steps.outcome.output.winner"), literal(racer));

const checkout = defineWorkflow({
  id: "checkout",
  steps: {
    charge: call(shop.ops.charge, { input: from("input") }),
    outcome: race(
      {
        shipped: receive(shop.inputs.shipped, { where: isThisOrder }),
        withdrawn: receive(shop.inputs.withdrawn, { where: isThisOrder }),
      },
      { after: ["charge"], input: from("input") },
    ),
    refund: call(shop.ops.refund, {
      input: from("steps.charge.output"),
      when: winnerIs("withdrawn"),
    }),
  },
  output: object({
    winner: from("steps.outcome.output.winner"),
    refund: firstOf(from("steps.refund.output"), literal(null)),
  }),
});

await using runtime = createLocalRuntime({
  ports: {
    shop: shop.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch_1" } }),
      refund: () => ({ ok: true, output: { refundId: "re_1" } }),
    }),
  },
});

const { runId: shippedRunId } = await runtime.run(checkout, {
  input: { orderId: "A-1" },
});
await runtime.push(
  shippedRunId,
  shop.inputs.shipped({ orderId: "A-1" }, { id: "s1" }),
);
const shipped = await runtime.run(shippedRunId);
console.log(shipped.output); // {"refund": null, "winner": "shipped"}
console.log(shipped.state.steps["outcome-withdrawn"]?.phase); // "cancelled"

const { runId: withdrawnRunId } = await runtime.run(checkout, {
  input: { orderId: "A-2" },
});
await runtime.push(
  withdrawnRunId,
  shop.inputs.withdrawn({ orderId: "A-2" }, { id: "w2" }),
);
const withdrawn = await runtime.run(withdrawnRunId);
console.log(withdrawn.output); // {"refund": {"refundId": "re_1"}, "winner": "withdrawn"}
const shippedRacer = withdrawn.state.steps["outcome-shipped"];
console.log([shippedRacer?.phase, shippedRacer?.by]); // ["cancelled", "outcome-withdrawn"]
