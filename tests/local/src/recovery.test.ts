// A run picked up by a fresh runtime after its first one stopped mid-call.

import { expect, test } from "bun:test";
import { defineModule, memory } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";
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

const checkout = plan({ name: "checkout" }, (p) => {
  p.call(
    "charge",
    payments.ops.charge,
    { amount: 5 },
    {
      retry: { attempts: 3, backoff: "1ms" },
    },
  );
});

test("a retried step does not call a non-idempotent op again after it was interrupted", async () => {
  const stores = memory();
  let called!: () => void;
  const calling = new Promise<void>((resolve) => {
    called = resolve;
  });
  const first = testRuntime({
    stores,
    adapters: {
      payments: payments.adapter({
        charge: (_input, _context, signal) => {
          called();
          return new Promise((resolve) => {
            signal.addEventListener("abort", () => {
              resolve({ ok: false, error: { message: "stopped" } });
            });
          });
        },
      }),
    },
  });
  const runId = await first.operator.start(checkout);
  const driving = first.operator.run(runId);
  await calling;
  await first[Symbol.asyncDispose]();
  await driving.catch(() => null);

  let charges = 0;
  await using second = testRuntime({
    uses: [checkout],
    stores,
    adapters: {
      payments: payments.adapter({
        charge: () => {
          charges += 1;
          return { ok: true, output: { chargeId: "ch" } };
        },
      }),
    },
  });
  const done = await second.operator.run(runId);
  expect(charges).toBe(0);
  expect(done.status).toBe("failed");
  expect(done.error?.code).toBe("interrupted");
});
