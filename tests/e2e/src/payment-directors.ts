// The DIRECTORS module of worker-app.test.ts's module run: a workflow that
// charges through a module, with the module's adapter beside it.

import { defineModule, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
    },
  },
});

export const directors = {
  checkout: plan({ name: "checkout" }, (p) => {
    p.call("charge", payments.ops.charge, { amount: 5 });
  }),
};

export const adapters = {
  payments: payments.adapter({
    charge: ({ amount }) => ({
      ok: true,
      output: { chargeId: `ch-${String(amount)}` },
    }),
  }),
};
