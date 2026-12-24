// The `where` of a `flow.receive` is a function like any other, so it sees
// what the workflow knows by then. Here it waits for the receipt of its own
// charge. Another charge's receipt is not lost: it stays for the next
// `receive` that takes it.

import { defineModule, type, workflow } from "@corbits-experimental/core";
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

const checkout = workflow({
  name: "checkout",
  version: "1",
  input: type({ amount: "number" }),
  uses: [payments],
  *run(flow, price) {
    const { chargeId } = yield* flow.call(payments.ops.charge, price);
    return yield* flow.receive(payments.inputs.settled, {
      where: (receipt) => receipt.chargeId === chargeId && receipt.paid,
    });
  },
});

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
// Each receipt that comes while it waits is a step in the log, taken or not.
console.log((await sale.state()).steps["settled-2"]?.inputId); // "payments:evt_2"
