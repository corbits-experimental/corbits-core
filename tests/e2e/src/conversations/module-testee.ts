// Port `module`: a module's adapter, as an application writes one. Its one
// call:
//
//   call  {key}  its idempotent op, on an input it answers without error, for
//         an intent of its own each time: the `PortResult` it answers

import { defineModule } from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import { callsTestee, type CallWorld } from "./calls.ts";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
});

function world(): CallWorld {
  const charged = new Map<string, string>();
  const adapter = payments.adapter({
    charge: (_input, { key }, signal) => {
      if (signal.aborted) {
        return { ok: false, error: { message: "aborted", code: "aborted" } };
      }
      const chargeId = charged.get(key) ?? `ch-${String(charged.size + 1)}`;
      charged.set(key, chargeId);
      return { ok: true, output: { chargeId } };
    },
  });
  let calls = 0;
  return {
    calls: {
      call: ({ key }, signal) =>
        Promise.resolve(
          adapter.charge?.(
            { amount: 5 },
            {
              runId: "run-1",
              intentId: `intent-${String((calls += 1))}`,
              directorRef: "p",
              key: String(key),
              bytes: { open: () => Promise.reject(new Error("no bytes")) },
            },
            signal,
          ),
        ),
    },
    close: () => Promise.resolve(),
  };
}

export const moduleTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the module's adapter", world);
