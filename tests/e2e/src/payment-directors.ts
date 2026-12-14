// The DIRECTORS module of worker-app.test.ts's module run: a workflow that
// charges through a module, with the module's adapter beside it.

import { defineModule } from "@corbits-experimental/core-protocol";
import { call, defineWorkflow, literal } from "@corbits-experimental/core";
import { type } from "arktype";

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
  checkout: defineWorkflow({
    id: "checkout",
    steps: {
      charge: call(payments.ops.charge, { input: literal({ amount: 5 }) }),
    },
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
