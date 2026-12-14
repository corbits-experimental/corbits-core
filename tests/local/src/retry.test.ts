// A step's retry as an adapter's failure asks for it.

import { expect, test } from "bun:test";
import {
  createLocalRuntime,
  virtualTime,
} from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import { call, defineWorkflow, literal } from "@corbits-experimental/core";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ id: "string" }),
    },
    alert: {
      input: type({ amount: "number" }),
      output: type({ id: "string" }),
    },
  },
});

function checkout(alerts: number[], retryAfterMs: number) {
  const workflow = defineWorkflow({
    id: "checkout",
    steps: {
      charge: call(payments.ops.charge, {
        input: literal({ amount: 5 }),
        retry: { attempts: 2, backoffMs: 1 },
        onFailure: "alert",
      }),
      alert: call(payments.ops.alert, { input: literal({ amount: 5 }) }),
    },
  });
  const runtime = createLocalRuntime({
    ...virtualTime("2026-12-01T09:00:00Z"),
    ports: {
      payments: payments.adapter({
        charge: () => ({
          ok: false,
          error: { message: "later", retryable: true, retryAfterMs },
        }),
        alert: ({ amount }) => {
          alerts.push(amount);
          return { ok: true, output: { id: "a" } };
        },
      }),
    },
  });
  return {
    workflow,
    runtime,
    [Symbol.asyncDispose]: () => runtime[Symbol.asyncDispose](),
  };
}

test("a retry waits as long as the adapter asks, up to a day", async () => {
  const alerts: number[] = [];
  await using made = checkout(alerts, 86_400_000);
  const { workflow, runtime } = made;
  const { runId } = await runtime.run(workflow);
  const timer = (await runtime.events(runId)).find(
    (e) => e.kind === "timer.set",
  );
  expect(timer?.data).toMatchObject({ at: "2026-12-02T09:00:00.000Z" });
  expect(alerts).toEqual([5]);
});

test("a wait of more than a day is not a Failure the log records: the step fails with invalid-output [run.failure.retry-after.adapter]", async () => {
  const alerts: number[] = [];
  await using made = checkout(alerts, 1e15);
  const { workflow, runtime } = made;
  const { runId } = await runtime.run(workflow);
  const failed = (await runtime.events(runId)).find(
    (e) => e.kind === "step.failed",
  );
  expect(failed?.data).toMatchObject({
    error: { code: "invalid-output" },
  });
  expect(alerts).toEqual([5]);
});
