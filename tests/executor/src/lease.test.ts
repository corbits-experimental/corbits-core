import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import type {
  Director,
  Lease,
  LogStore,
  PortResult,
} from "@corbits-experimental/core-protocol";
import {
  listTools,
  live,
  nodeStart,
  scriptedDirector,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores, setup } from "./harness.ts";

const director = scriptedDirector({
  started: [listTools("i1")],
  i1: [{ type: "complete" }],
});
const idle = scriptedDirector({ started: [] });

// A run started on `stores` as a node starts one, not yet run.
async function started(scripted: Director, stores: Stores) {
  const { executor, runId } = await setup({}, scripted, { stores });
  await nodeStart(stores, scripted.ref, runId);
  return { executor, runId };
}

test("a lease the store fenced out is not renewed by its token on the next run [executor.lease.refused-dropped]", async () => {
  const base = memoryStores();
  let fencing = false;
  const renewed: number[] = [];
  const logStore: LogStore = {
    ...base.logStore,
    append: (req, signal) =>
      fencing && req.events.length > 0
        ? Promise.resolve({ ok: false, error: "LeaseLost" })
        : base.logStore.append(req, signal),
  };
  const lease: Lease = {
    ...base.lease,
    renew: (req, signal) => {
      renewed.push(req.lease);
      return base.lease.renew(req, signal);
    },
  };
  const { executor, runId } = await started(director, {
    ...base,
    logStore,
    lease,
  });
  fencing = true;
  expect((await executor.run(runId)).status).toBe("lost");
  fencing = false;
  await executor.run(runId);
  expect(renewed).toEqual([]);
});

test("an executor that has kept no state of a run, having only found it busy, is cold: its next run reads the log from seq 1 [exec.keeps.rebuildable][executor.keeps.cold]", async () => {
  const base = memoryStores();
  const reads: number[] = [];
  const logStore: LogStore = {
    ...base.logStore,
    read: (req, signal) => {
      reads.push(req.fromSeq ?? 1);
      return base.logStore.read(req, signal);
    },
  };
  const { executor, runId } = await started(idle, { ...base, logStore });
  const held = await base.lease.acquire(
    { runId, executorId: "exec-b", ttlMs: 1_000 },
    live(),
  );
  expect((await executor.run(runId)).status).toBe("busy");
  if (held.ok) {
    await base.lease.release({ runId, lease: held.lease }, live());
  }
  reads.length = 0;
  expect((await executor.run(runId)).status).toBe("idle");
  expect(reads[0]).toBe(1);
});

test("a lease whose renewal the store answered lost is dropped: the run is `lost`, and the lease is neither released nor renewed by its token on the next run [executor.lease.refused-dropped]", async () => {
  const base = memoryStores();
  const calls: string[] = [];
  const lease: Lease = {
    ...base.lease,
    renew: (req) => {
      calls.push(`renew ${String(req.lease)}`);
      return Promise.resolve({ ok: false, error: "LeaseLost" });
    },
    release: (req, signal) => {
      calls.push(`release ${String(req.lease)}`);
      return base.lease.release(req, signal);
    },
  };
  const answer = Promise.withResolvers<PortResult<unknown>>();
  const { executor, runId, start } = await setup(
    { "tools.list": () => answer.promise },
    director,
    { leaseTtlMs: 40, stores: { ...base, lease } },
  );
  expect((await start()).status).toBe("lost");
  // Lease 1 was the node's, to start the run.
  expect(calls).toEqual(["release 1", "renew 2"]);
  answer.resolve({ ok: true, output: { tools: [] } });
  // The store still holds the dropped lease until its TTL has passed.
  await Bun.sleep(60);
  expect((await executor.run(runId)).status).toBe("done");
  expect(calls).toEqual(["release 1", "renew 2", "release 3"]);
});

test("an executor given no `leaseTtlMs` acquires its lease for 30 s [executor.defaults.lease-ttl]", async () => {
  const base = memoryStores();
  const ttls: number[] = [];
  const lease: Lease = {
    ...base.lease,
    acquire: (req, signal) => {
      ttls.push(req.ttlMs);
      return base.lease.acquire(req, signal);
    },
  };
  const stores = { ...base, lease };
  const executor = createExecutor({
    executorId: "exec-a",
    ports: stores,
    directors: () => Promise.resolve(idle),
  });
  await nodeStart(base, idle.ref, "run-default-ttl");
  expect((await executor.run("run-default-ttl")).status).toBe("idle");
  expect(ttls).toEqual([30_000]);
});

// Half of it is past the 2^31-1 ms a timer takes, where one fires at once.
const DAYS_60 = 60 * 86_400_000;

test("a lease of 60 days is not renewed while a short cycle holds it", async () => {
  const base = memoryStores();
  let renewals = 0;
  const lease: Lease = {
    ...base.lease,
    renew: (req, signal) => {
      renewals += 1;
      return base.lease.renew(req, signal);
    },
  };
  const { start } = await setup(
    {
      "tools.list": async () => {
        await Bun.sleep(100);
        return { ok: true, output: { tools: [] } };
      },
    },
    director,
    { leaseTtlMs: DAYS_60, stores: { ...base, lease } },
  );
  expect((await start()).status).toBe("done");
  expect(renewals).toBe(0);
});
