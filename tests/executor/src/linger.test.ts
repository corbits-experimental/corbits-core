// A run at rest whose executor lingers on it: the lease it
// keeps and the pulls it waits in.

import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import type { Inbox, Lease } from "@corbits-experimental/core-protocol";
import {
  executorFor,
  live,
  nodeStart,
  scriptedDirector,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores } from "./harness.ts";

const director = scriptedDirector({
  started: [],
  in1: [{ type: "complete" }],
});

let runs = 0;

// A run started on memory stores and an executor that lingers `lingerMs` on
// it, with what the executor asked of the lease and each pull's `waitMs`.
async function lingering(options: { lingerMs?: number; leaseTtlMs: number }) {
  const base = memoryStores();
  const runId = `linger-${String((runs += 1))}`;
  const asked: string[] = [];
  const waits: (number | undefined)[] = [];
  const noting =
    <Q, A>(name: string, call: (req: Q, signal?: AbortSignal) => Promise<A>) =>
    (req: Q, signal?: AbortSignal): Promise<A> => {
      asked.push(name);
      return call(req, signal);
    };
  const lease: Lease = {
    ...base.lease,
    acquire: noting("acquire", base.lease.acquire),
    renew: noting("renew", base.lease.renew),
    release: noting("release", base.lease.release),
  };
  const inbox: Inbox = {
    ...base.inbox,
    pull: (req, signal) => {
      waits.push(req.waitMs);
      return base.inbox.pull(req, signal);
    },
  };
  const executor = createExecutor({
    executorId: "exec-a",
    ports: { ...base, lease, inbox },
    directors: () => Promise.resolve(director),
    ...options,
  });
  await nodeStart(base, director.ref, runId);
  // Whether another executor finds the run held.
  const other = executorFor(createExecutor, base, director, "exec-b");
  const elsewhere = async () => (await other.run(runId)).status;
  const push = () => {
    const data = {
      inputId: "in1",
      signalName: "n",
      signalId: "s",
      payload: {},
    };
    const input = { kind: "input.signal", data } as const;
    return base.inbox.push({ runId, input }, live());
  };
  return { executor, runId, asked, waits, elsewhere, push };
}

test("with `lingerMs`, a cycle that comes to rest keeps the run's lease and waits in `inbox.pull` for `lingerMs`, then releases it and ends `idle` [executor.linger]", async () => {
  const run = await lingering({ lingerMs: 150, leaseTtlMs: 1_000 });
  const began = performance.now();
  const running = run.executor.run(run.runId);
  await Bun.sleep(50);
  expect(await run.elsewhere()).toBe("busy");
  expect(run.asked).toEqual(["acquire"]);
  expect((await running).status).toBe("idle");
  expect(performance.now() - began).toBeGreaterThanOrEqual(145);
  expect(run.asked).toEqual(["acquire", "release"]);
  // The pull that waits out the linger, and the last, which waits for nothing.
  expect(run.waits[0]).toBe(150);
  expect(run.waits.at(-1)).toBeUndefined();
  expect(await run.elsewhere()).toBe("idle");
});

test("given no `lingerMs` a cycle that comes to rest waits in no pull and releases its lease at once [executor.linger.default]", async () => {
  const run = await lingering({ leaseTtlMs: 1_000 });
  expect((await run.executor.run(run.runId)).status).toBe("idle");
  expect(run.waits).toEqual([undefined]);
  expect(run.asked).toEqual(["acquire", "release"]);
  expect(await run.elsewhere()).toBe("idle");
});

test("an input sent while a run lingers is taken at once by the `run` call that lingers, under the lease it holds: no claim and no new acquire [executor.linger.taken]", async () => {
  const run = await lingering({ lingerMs: 5_000, leaseTtlMs: 60_000 });
  const began = performance.now();
  const running = run.executor.run(run.runId);
  await Bun.sleep(50);
  await run.push();
  expect((await running).status).toBe("done");
  expect(performance.now() - began).toBeLessThan(1_000);
  expect(run.asked).toEqual(["acquire", "release"]);
});

test("while a run lingers each pull waits at most half the lease's TTL and the lease is renewed meanwhile, so a linger of four TTLs still holds the run at its end [executor.linger.renewed]", async () => {
  const run = await lingering({ lingerMs: 400, leaseTtlMs: 100 });
  const running = run.executor.run(run.runId);
  await Bun.sleep(330);
  expect(await run.elsewhere()).toBe("busy");
  expect((await running).status).toBe("idle");
  const waited = run.waits.filter((ms) => ms !== undefined);
  expect(waited.length).toBeGreaterThanOrEqual(8);
  expect(Math.max(...waited)).toBe(50);
  const renewals = run.asked.filter((name) => name === "renew");
  expect(renewals.length).toBeGreaterThanOrEqual(6);
  expect(run.asked.filter((name) => name === "acquire")).toHaveLength(1);
});
