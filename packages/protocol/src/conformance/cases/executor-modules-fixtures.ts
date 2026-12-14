import { type } from "arktype";
import { defineModule, type ModuleAdapter } from "../../index.ts";
import { scriptedDirector } from "./executor-support.ts";

// The module the module cases run, a director that calls it, and a
// provider that serves it.

export const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
    refund: {
      input: type({ chargeId: "string" }),
      output: type({ refunded: "boolean" }),
    },
  },
  inputs: { receipt: type({ chargeId: "string" }) },
});

export const ORDER = "test/order";

export function order(
  op: "charge" | "refund",
  key?: string,
): ReturnType<typeof scriptedDirector> {
  const issued =
    op === "charge"
      ? payments.ops.charge.issue({ amount: 5 }, "c1")
      : payments.ops.refund.issue({ chargeId: "ch" }, "c1");
  const keyed = key === undefined ? issued : { ...issued, key };
  const director = scriptedDirector(
    { started: [keyed], c1: [{ type: "complete" }] },
    ORDER,
  );
  return { ...director, modules: [payments] };
}

// A provider that charges once per idempotency key, however often asked.
export function provider(): {
  adapter: ModuleAdapter;
  calls: string[];
  inputs: unknown[];
  charges: number;
} {
  const byKey = new Map<string, string>();
  const seen = {
    adapter: {} as ModuleAdapter,
    calls: [] as string[],
    inputs: [] as unknown[],
    charges: 0,
  };
  seen.adapter = payments.adapter({
    charge: (input, { key }) => {
      seen.calls.push(key);
      seen.inputs.push(input);
      if (!byKey.has(key)) {
        seen.charges += 1;
        byKey.set(key, `ch-${String(seen.charges)}`);
      }
      return { ok: true, output: { chargeId: byKey.get(key) ?? "" } };
    },
    refund: () => ({ ok: true, output: { refunded: true } }),
  });
  return seen;
}
