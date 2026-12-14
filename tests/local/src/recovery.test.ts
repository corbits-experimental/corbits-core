// A run picked up by a fresh runtime after its first one stopped mid-call.

import { expect, test } from "bun:test";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import { call, defineWorkflow, literal } from "@corbits-experimental/core";
import { type } from "arktype";
import { memoryStores } from "./support.ts";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
    },
  },
});

const checkout = defineWorkflow({
  id: "checkout",
  steps: {
    charge: call(payments.ops.charge, {
      input: literal({ amount: 5 }),
      retry: { attempts: 3, backoffMs: 1 },
    }),
  },
});

test("a retried step does not call a non-idempotent op again after it was interrupted", async () => {
  const stores = memoryStores();
  let called!: () => void;
  const calling = new Promise<void>((resolve) => {
    called = resolve;
  });
  const first = createLocalRuntime({
    ports: {
      ...stores,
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
  const runId = await first.start(checkout);
  const driving = first.run(runId);
  await calling;
  await first[Symbol.asyncDispose]();
  await driving.catch(() => null);

  let charges = 0;
  await using second = createLocalRuntime({
    directors: [checkout],
    ports: {
      ...stores,
      payments: payments.adapter({
        charge: () => {
          charges += 1;
          return { ok: true, output: { chargeId: "ch" } };
        },
      }),
    },
  });
  const done = await second.run(runId);
  expect(charges).toBe(0);
  expect(done.status).toBe("failed");
  expect(done.error?.code).toBe("interrupted");
});
