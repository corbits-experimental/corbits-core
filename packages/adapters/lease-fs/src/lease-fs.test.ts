import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  leaseCases,
  leaseNodeCases,
  leaseClockCases,
  leaseSharedCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLeaseFs } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "lease-fs-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let dirs = 0;
const freshDir = (): string => {
  dirs += 1;
  return join(root, String(dirs));
};

conformance(
  "lease-fs",
  () => {
    const dir = freshDir();
    return Promise.resolve({
      port: createLeaseFs({ dir }),
      another: () => Promise.resolve(createLeaseFs({ dir })),
    });
  },
  [...leaseCases, ...leaseNodeCases, ...leaseSharedCases],
);

conformance(
  "lease-fs at a clock",
  () => {
    const dir = freshDir();
    return Promise.resolve({
      port: (clock: Clock) => createLeaseFs({ dir, clock }),
    });
  },
  leaseClockCases,
);

test("lease-fs keeps a lease in its run's lease.json, its number an integer counted from 1, and takes no file beside the run directories for a run [adapter.store.backing][adapter.lease.count]", async () => {
  const dir = freshDir();
  let now = 1_000;
  const lease = createLeaseFs({ dir, clock: () => new Date(now) });
  await lease.acquire({ runId: "run", executorId: "a", ttlMs: 100 }, live());
  const file = JSON.parse(
    await readFile(join(dir, "run", "lease.json"), "utf8"),
  ) as unknown;
  expect(file).toMatchObject({ lease: 1, executorId: "a" });
  await writeFile(join(dir, "README"), "");
  now = 2_000;
  expect(await lease.abandoned({ limit: 5 }, live())).toEqual([
    { runId: "run", lease: 1, waitedMs: 900 },
  ]);
});

test("lease-fs keeps a released lease's expiry at the epoch, or at the release's time when it is released `unfinished`, so `abandoned` lists the second and never the first [adapter.lease.expiry]", async () => {
  const dir = freshDir();
  const lease = createLeaseFs({ dir, clock: () => new Date(5_000) });
  const stored = async (runId: string): Promise<unknown> =>
    JSON.parse(await readFile(join(dir, runId, "lease.json"), "utf8"));
  await lease.acquire({ runId: "clean", executorId: "a", ttlMs: 9 }, live());
  await lease.acquire({ runId: "left", executorId: "a", ttlMs: 9 }, live());
  await lease.release({ runId: "clean", lease: 1 }, live());
  await lease.release({ runId: "left", lease: 1, unfinished: true }, live());
  const epoch = new Date(0).toISOString();
  expect(await stored("clean")).toEqual({ lease: 1, expiresAt: epoch });
  const at = new Date(5_000).toISOString();
  expect(await stored("left")).toEqual({ lease: 1, expiresAt: at });
  expect(await lease.abandoned({ limit: 5 }, live())).toEqual([
    { runId: "left", lease: 1, waitedMs: 0 },
  ]);
});

test("lease-fs, which another process may write, listens by polling: with nothing changed its `listen` resolves 250 ms after the call [adapter.listen.polling]", async () => {
  const lease = createLeaseFs({ dir: freshDir() });
  const from = performance.now();
  await lease.listen(live());
  const waited = performance.now() - from;
  expect(waited).toBeGreaterThanOrEqual(240);
  expect(waited).toBeLessThan(1_000);
});
