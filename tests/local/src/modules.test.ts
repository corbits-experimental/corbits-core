// A workflow's module steps on a local runtime: the key an op's adapter is
// given, inputs that come before the run's first cycle, and a run parked in
// a `receive`.

import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  defineModule,
  memory,
  runtime,
  type Duration,
  type Event,
} from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { LogStore } from "@corbits-experimental/core-protocol";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string" }) },
});

const billing = defineModule({
  name: "billing",
  inputs: { paid: type({ invoice: "string" }) },
});

const settled = (timeout?: Duration) =>
  plan({ name: "settle" }, (p) => {
    p.receive("settled", payments.inputs.settled, timeout ? { timeout } : {});
  });

const retry = { attempts: 2, backoff: "1ms" } as const;
const noCharge = payments.adapter({
  charge: () => ({ ok: true, output: { chargeId: "ch" } }),
});

test("a workflow step's key names its run, `<runId>/call-<stepId>`, the same on every attempt: two runs of one workflow charge under different keys, and a retry under its run's same key, which the adapter is given as it is [module.key.workflow-step][sdk.module.call.attempt][sdk.workflow.step.retry]", async () => {
  const keys: string[] = [];
  const checkout = plan({ name: "checkout" }, (p) => {
    p.call("charge", payments.ops.charge, { amount: 5 }, { retry });
  });
  await using app = testRuntime({
    now: "2026-12-01T09:00:00Z",
    adapters: {
      payments: payments.adapter({
        // The first call of each run fails, so each run retries once.
        charge: (_input, { key }) => {
          keys.push(key);
          if (keys.filter((k) => k === key).length === 1) {
            return { ok: false, error: { message: "busy", retryable: true } };
          }
          return { ok: true, output: { chargeId: `ch_${key}` } };
        },
      }),
    },
  });
  const first = await app.operator.start(checkout);
  const second = await app.operator.start(checkout);
  expect((await app.operator.run(first)).status).toBe("completed");
  expect((await app.operator.run(second)).status).toBe("completed");
  const [a, b] = [keys[0] ?? "", keys[2] ?? ""];
  expect(keys).toEqual([a, a, b, b]);
  expect([a, b]).toEqual([`${first}/call-charge`, `${second}/call-charge`]);
  expect(a).not.toBe(b);
});

test("a `receive` step that starts takes the first input of its kind the run already holds: one pushed before the run's first cycle is queued and completes the step [sdk.module.receive.started]", async () => {
  await using app = testRuntime({ adapters: { payments: noCharge } });
  const runId = await app.operator.start(settled());
  await app.operator.push(
    runId,
    payments.inputs.settled({ chargeId: "ch_1" }, { id: "evt_1" }),
  );
  const done = await app.operator.run(runId);
  expect(done.status).toBe("completed");
  expect(done.output).toEqual({ settled: { chargeId: "ch_1" } });
});

test("a module input pushed before the run's director.resolved is accepted and queued, and the executor records it input.refused unknown-module when the director does not carry its module [input.accept.before-resolved]", async () => {
  await using app = testRuntime({ adapters: { payments: noCharge } });
  const runId = await app.operator.start(settled());
  await app.operator.push(
    runId,
    billing.inputs.paid({ invoice: "i" }, { id: "1" }),
  );
  expect((await app.operator.run(runId)).waitingOn).toBe("input");
  const refused = (await app.operator.events(runId)).find(
    (event) => event.kind === "input.refused",
  );
  expect(refused?.data).toMatchObject({
    inputId: "billing:1",
    code: "unknown-module",
  });
});

test("an input queued for a run that ends without waiting is recorded refused and acked [input.ended.acked][input.pulled#ended]", async () => {
  const inbox = createInboxMemory();
  const checkout = plan({ name: "checkout" }, (p) => {
    p.call("charge", payments.ops.charge, { amount: 5 });
  });
  await using app = testRuntime({
    stores: { ...memory(), inbox },
    adapters: { payments: noCharge },
  });
  const runId = await app.operator.start(checkout);
  const early = payments.inputs.settled({ chargeId: "ch" }, { id: "early" });
  await app.operator.push(runId, early);
  expect((await app.operator.run(runId)).status).toBe("completed");
  const refused = (await app.operator.events(runId)).at(-1);
  expect(refused?.kind).toBe("input.refused");
  expect(refused?.data).toMatchObject({ inputId: "payments:early" });
  expect(await inbox.pull({ runId, max: 10 })).toEqual([]);
});

test("run returns at once on a receive with a minute's deadline, and the deadline still fails the step [timer.deadline]", async () => {
  await using app = testRuntime({
    adapters: { payments: noCharge },
  });
  const runId = await app.operator.start(settled("60s"));
  const began = performance.now();
  const parked = await app.operator.run(runId);
  expect(performance.now() - began).toBeLessThan(1_000);
  expect([parked.status, parked.waitingOn]).toEqual(["running", "input"]);
  await app.pass("60s");
  let ended: Event | undefined;
  for await (const event of app.operator.watch(runId)) ended = event;
  expect(ended?.kind).toBe("run.failed");
  expect((await app.operator.run(runId)).error?.code).toBe("timeout");
});

test("looking at a module run again reads only what was appended since", async () => {
  const store = createLogStoreMemory();
  const reads: number[] = [];
  const logStore: LogStore = {
    ...store,
    read: (req, signal) => {
      reads.push(req.fromSeq ?? 1);
      return store.read(req, signal);
    },
  };
  await using app = runtime({
    stores: { ...memory(), logStore },
    adapters: { payments: noCharge },
  });
  const { runId } = await app.operator.run(settled());
  await app.operator.state(runId);
  reads.length = 0;
  await app.operator.push(
    runId,
    payments.inputs.settled({ chargeId: "ch_1" }, { id: "evt_1" }),
  );
  await app.operator.run(runId);
  await app.operator.state(runId);
  expect(reads).not.toContain(1);
});

// An adapter whose first charge fails and whose later ones succeed, and the
// inputs it was given.
function busyOnce() {
  const inputs: unknown[] = [];
  const charge = (input: unknown) => {
    inputs.push(input);
    return inputs.length === 1
      ? { ok: false as const, error: { message: "busy", retryable: true } }
      : { ok: true as const, output: { chargeId: "ch" } };
  };
  return { inputs, adapter: payments.adapter({ charge }) };
}
const five = { amount: 5 };

test("a `call` step calls its op with the step's input and the op's output is the step's; a failed attempt is tried again under `retry`, each attempt with its own intent id and the same key, `<runId>/call-<stepId>`, which the intent records [sdk.module.call][sdk.module.call.output][sdk.module.call.attempt][sdk.module.call.failure]", async () => {
  const { inputs, adapter } = busyOnce();
  await using app = testRuntime({
    now: "2026-12-01T09:00:00Z",
    adapters: { payments: adapter },
  });
  const done = await app.operator.run(
    plan({ name: "checkout" }, (p) => {
      p.call("charge", payments.ops.charge, five, { retry });
    }),
  );
  expect(done.output).toEqual({ charge: { chargeId: "ch" } });
  expect(inputs).toEqual([{ amount: 5 }, { amount: 5 }]);
  const key = `${done.runId}/call-charge`;
  const intents = (await app.operator.events(done.runId))
    .filter((event) => event.kind === "intent.payments:charge")
    .map((event) => event.data);
  expect(intents).toEqual([
    { intentId: "call-charge-1", key, input: { amount: 5 } },
    { intentId: "call-charge-2", key, input: { amount: 5 } },
  ]);
});

test("an op's failure is its `call` step's: with no attempt left it fails the run with that failure, or starts the step's `onFailure` step [sdk.module.call.failure]", async () => {
  await using app = testRuntime({
    adapters: { payments: busyOnce().adapter },
  });
  const failed = await app.operator.run(
    plan({ name: "checkout" }, (p) => {
      p.call("charge", payments.ops.charge, five);
    }),
  );
  expect(failed.error).toEqual({ message: "busy", retryable: true });
  await using other = testRuntime({
    adapters: { payments: busyOnce().adapter },
  });
  const routed = await other.operator.run(
    plan({ name: "checkout" }, (p) => {
      p.call("charge", payments.ops.charge, five, { onFailure: "sorry" });
      p.compute("sorry", null, () => "sorry");
    }),
  );
  const kinds = (await other.operator.events(routed.runId)).map(
    (event) => event.kind,
  );
  expect(kinds.slice(-4)).toEqual([
    "step.failed",
    "step.started",
    "step.completed",
    "run.completed",
  ]);
  expect(routed.output).toEqual({ sorry: "sorry" });
});

test('an input that does not fit the op\'s input shape fails the `call` step for good with `code: "invalid-input"`, naming the op: the op is not called and no retry is made [sdk.module.call.invalid-input]', async () => {
  const { inputs, adapter } = busyOnce();
  await using app = testRuntime({ adapters: { payments: adapter } });
  // It says nothing of its input, so what does not fit comes to the step.
  const workflow = plan({ name: "checkout" }, (p) => {
    p.call("charge", payments.ops.charge, p.input as never, { retry });
  });
  const failed = await app.operator.run(workflow, {
    input: { amount: "five" },
  });
  expect(failed.error).toEqual({
    message:
      "step charge: its input does not fit payments@1/charge: amount must be a number (was a string)",
    code: "invalid-input",
  });
  expect(inputs).toEqual([]);
  const starts = (await app.operator.events(failed.runId)).filter(
    (event) => event.kind === "step.started",
  );
  expect(starts).toHaveLength(1);
});
