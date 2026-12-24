// A module puts one kind of outside work under one name. Its ops are calls
// the run makes out, and its inputs are events pushed in from outside.
// 12-modules/01-notes covers modules on their own. A plan calls an op with
// `p.call`, as it does a tool, and `retry` goes with both. `p.receive`
// waits for one of the module's inputs, pushed in by whoever has it, here a
// payment provider's webhook, and gives its data.

import { defineModule, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number", currency: "string" }),
      output: type({ chargeId: "string" }),
      // It is safe to call again, because the provider charges once for
      // each key (12-modules/03-a-module-by-hand).
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});

const checkout = plan(
  { name: "checkout", input: type({ amount: "number", currency: "string" }) },
  (p) => {
    const charge = p.call("charge", payments.ops.charge, p.input, {
      retry: { attempts: 2, backoff: "10ms" },
    });
    // It reads nothing of the charge, so only `after` makes it wait for the
    // charge to be made.
    const paid = p.receive("paid", payments.inputs.settled, {
      after: [charge],
      where: (receipt) => receipt.paid,
    });
    return { charge, paid };
  },
);

let chargeAttempts = 0;
await using app = testRuntime({
  adapters: {
    payments: payments.adapter({
      charge: () => {
        chargeAttempts += 1;
        return chargeAttempts === 1
          ? { ok: false, error: { message: "provider busy" } }
          : { ok: true, output: { chargeId: "ch_1" } };
      },
    }),
  },
});
const sale = await app.start(checkout, { amount: 5, currency: "EUR" });
const charged = await sale.settled();
console.log(charged.status, charged.waitingOn); // "waiting input"
console.log((await sale.state()).steps["charge"]?.attempt); // 2

// The provider's webhook pushes a declined attempt, then the payment. The
// `where` lets the first one pass by.
const { settled } = payments.inputs;
await sale.push(settled({ chargeId: "ch_1", paid: false }, { id: "evt_1" }));
await sale.push(settled({ chargeId: "ch_1", paid: true }, { id: "evt_2" }));
const finished = await sale.settled();

console.log(finished.status); // "completed"
console.log(finished.output); // {"charge": {"chargeId": "ch_1"}, "paid": {"chargeId": "ch_1", "paid": true}}
console.log(payments.read(await sale.state()).settled.length); // 2
