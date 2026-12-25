import { expect, test } from "bun:test";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  leaseCases,
  leaseNodeCases,
  leaseClockCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLeaseMemory } from "./index.ts";

conformance(
  "lease-memory",
  () => Promise.resolve({ port: createLeaseMemory() }),
  [...leaseCases, ...leaseNodeCases],
);

conformance(
  "lease-memory at a clock",
  () =>
    Promise.resolve({ port: (clock: Clock) => createLeaseMemory({ clock }) }),
  leaseClockCases,
);

test("lease-memory's `listen` wakes on the change itself, an unfinished release or a lease running out, and not before [adapter.listen.memory]", async () => {
  const lease = createLeaseMemory();
  await lease.acquire({ runId: "run", executorId: "a", ttlMs: 9e6 }, live());
  let woke = false;
  const released = lease.listen(live()).then(() => (woke = true));
  await Bun.sleep(300);
  expect(woke).toBe(false);
  await lease.release({ runId: "run", lease: 1, unfinished: true }, live());
  await released;
  await lease.acquire({ runId: "run", executorId: "a", ttlMs: 50 }, live());
  const from = performance.now();
  await lease.listen(live());
  const waited = performance.now() - from;
  expect(waited).toBeGreaterThanOrEqual(30);
  expect(waited).toBeLessThan(240);
});

// Past the 2^31-1 ms setTimeout takes, a delay fires at once.
test("lease-memory's `listen` does not wake for a lease that runs out in 30 days", async () => {
  const lease = createLeaseMemory();
  const ttlMs = 30 * 86_400_000;
  await lease.acquire({ runId: "run", executorId: "a", ttlMs }, live());
  let woke = false;
  const released = lease.listen(live()).then(() => (woke = true));
  await Bun.sleep(100);
  expect(woke).toBe(false);
  await lease.release({ runId: "run", lease: 1, unfinished: true }, live());
  await released;
});
