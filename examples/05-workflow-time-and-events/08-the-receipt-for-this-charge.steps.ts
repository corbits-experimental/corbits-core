// `p.receive` takes `of`, a reference like any step's input, and its
// `where` gets both the data that arrived and what `of` reads. So a step
// can wait for the receipt of its own charge, and leave another charge's
// receipt for whoever waits on that one.

import { defineModule, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});

const checkout = plan(
  { name: "checkout", input: type({ amount: "number" }) },
  (p) => {
    const charge = p.call("charge", payments.ops.charge, p.input);
    return p.receive("paid", payments.inputs.settled, {
      of: charge.chargeId,
      where: (receipt, chargeId) =>
        receipt.chargeId === chargeId && receipt.paid,
    });
  },
);

await using app = testRuntime({
  adapters: {
    payments: payments.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch_7" } }),
    }),
  },
});
const sale = await app.start(checkout, { amount: 5 });

// Another charge's receipt, then this one's.
const { settled } = payments.inputs;
await sale.push(settled({ chargeId: "ch_3", paid: true }, { id: "evt_1" }));
await sale.push(settled({ chargeId: "ch_7", paid: true }, { id: "evt_2" }));
const finished = await sale.settled();

console.log(finished.status); // "completed"
console.log(finished.output); // {"chargeId": "ch_7", "paid": true}
console.log((await sale.state()).steps["paid"]?.inputId); // "payments:evt_2"
