import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import type { Command, Director } from "@corbits-experimental/core-protocol";
import {
  MODULES,
  live,
  nodeStart,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores } from "./harness.ts";

const REF = "test/module-gone";
const chargeOnce = (intentId: string): Command =>
  ({
    type: "module",
    kind: "intent.payments:charge",
    data: { amount: 5 },
    intentId,
  }) as never;

// A port that hangs until it is let go, and when it has been called `n` times.
function neverAnswers(n: number) {
  const begun = Promise.withResolvers<void>();
  let calls = 0;
  const charge = (_input: unknown, _context: unknown, signal: AbortSignal) => {
    calls += 1;
    if (calls === n) begun.resolve();
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        reject(new Error("gone"));
      });
    });
  };
  return { port: { charge }, begun: begun.promise };
}

// Each op left in flight gets its outcome in a decision of its own, so the
// second is written after the new code has declared no module.
test("a run with two ops in flight goes on under code that declares their module no longer [transition.module-declared]", async () => {
  const base = memoryStores();
  const runId = "module-gone";
  const before: Director = {
    ref: REF,
    hash: "h1",
    modules: [MODULES.payments],
    decide: (_state, cause) =>
      cause.type === "started" ? [chargeOnce("c1"), chargeOnce("c2")] : [],
  };
  const after: Director = {
    ref: REF,
    hash: "h2",
    decide: (state) =>
      state.inFlight.length === 0
        ? [{ type: "complete", output: { ref: "json:1" } }]
        : [],
  };
  const hanging = neverAnswers(2);
  const executor = (executorId: string, director: Director, ports: object) =>
    createExecutor({
      executorId,
      ports: { ...base, ...ports } as never,
      directors: () => Promise.resolve(director),
      leaseTtlMs: 1000,
    });
  const first = executor("a", before, { payments: hanging.port });
  await nodeStart(base, REF, runId);
  const running = first.run(runId);
  await hanging.begun;
  await first.stop();
  await running;

  const { status } = await executor("b", after, {}).run(runId);
  expect(status).toBe("done");
  const log = await base.logStore.read({ runId }, live());
  const outcomes = log.filter(
    ({ kind }) => (kind as string) === "outcome.payments:charge",
  );
  expect(outcomes).toHaveLength(2);
});
