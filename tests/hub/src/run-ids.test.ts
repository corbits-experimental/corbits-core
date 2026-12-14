// A run id on one node, through the node's own procedures: a delete that
// dies half way, forks under a deleted or taken id, and the ids a hub
// mints. What the routes answer is data (conformance hub/http-run-ids.jsonl).

import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  deleteRun,
  forkRun,
  startRun,
  type Blobs,
  type LogStore,
  createBlobsMemory,
} from "@corbits-experimental/core-protocol";
import { appendAs, call, memoryHub } from "./index.ts";

const start = (runId: string, input = "hi") => ({
  directorRef: "p",
  trigger: { type: "manual", payload: input },
  runId,
});

// Stores over memory whose log store's delete fails once, and whose blob
// store counts the runs it was given blobs for.
function stores(): {
  logStore: LogStore;
  lease: ReturnType<typeof createLeaseMemory>;
  inbox: ReturnType<typeof createInboxMemory>;
  blobs: Blobs;
  put: string[];
} {
  const memory = createLogStoreMemory();
  let fails = 1;
  const logStore: LogStore = {
    ...memory,
    delete: (req, signal) => {
      if (fails-- > 0) return Promise.reject(new Error("store down"));
      return memory.delete(req, signal);
    },
  };
  const held = createBlobsMemory();
  const put: string[] = [];
  const blobs: Blobs = {
    ...held,
    put: (req, signal) => {
      put.push(req.runId);
      return held.put(req, signal);
    },
  };
  const lease = createLeaseMemory();
  return { logStore, lease, inbox: createInboxMemory(), blobs, put };
}

test("`deleteRun` first retires the run's lease: a delete that dies half way leaves a run no one starts, the next delete removes the log that was left, and one after it answers no-such-run; a fork under the deleted id is refused `run-deleted` (`run <id> was deleted: a run id is used once`) as a start is [log.append.run-id-once][erase.delete-run.retires][erase.delete-run.half-way][erase.retired#log-left][erase.retired#no-log-left][fork.refused#deleted]", async () => {
  const { put, ...ports } = stores();
  const { hub } = memoryHub({ ports, spill: { over: 0 } });
  const states = { forget: () => {} };
  const node = { ports, executorId: "node", spill: { over: 0 }, states };
  await call(hub, "POST", "/runs", start("r1"));
  await appendAs(hub, "r1", [["run.completed", {}]]);
  await expect(deleteRun(node, "r1")).rejects.toThrow("store down");
  expect(await startRun(node, start("r1"))).toBe("deleted");
  expect(await deleteRun(node, "r1")).toEqual({ ok: true });
  expect(await ports.logStore.head({ runId: "r1" })).toBe(0);
  expect(await deleteRun(node, "r1")).toMatchObject({
    ok: false,
    error: { code: "no-such-run" },
  });
  // A start or a fork refused under the deleted id stores nothing for it.
  put.length = 0;
  await call(hub, "POST", "/runs", start("src"));
  const forked = await forkRun(node, { from: "src", through: 1, runId: "r1" });
  const message = "run r1 was deleted: a run id is used once";
  expect(forked).toEqual({
    ok: false,
    error: { code: "run-deleted", message },
  });
  expect(await startRun(node, start("r1", "again"))).toBe("deleted");
  expect(put).toEqual(["src"]);
});

test("forkRun copies each blob a copied event names into the new run's blobs under a name of its own, and the copied event names the copy: no blob name is in both runs [fork.blobs.copied]", async () => {
  const { put: _put, ...ports } = stores();
  const { hub } = memoryHub({ ports, spill: { over: 0 } });
  const states = { forget: () => {} };
  const node = { ports, executorId: "node", spill: { over: 0 }, states };
  await call(hub, "POST", "/runs", start("src"));
  const copy = { from: "src", through: 1, runId: "copy" };
  expect(await forkRun(node, copy)).toEqual({ ok: true, runId: "copy" });
  const named = async (runId: string): Promise<string[]> =>
    (await ports.logStore.read({ runId })).flatMap((e) =>
      (e.blobs ?? []).map(({ blob }) => blob),
    );
  const [theirs, mine] = [await named("src"), await named("copy")];
  expect(theirs.length).toBeGreaterThan(0);
  expect(mine.filter((name) => theirs.includes(name))).toEqual([]);
  const held = (runId: string, ids: string[]): Promise<unknown[]> =>
    ports.blobs.stat({ runId, ids });
  expect(await held("copy", mine)).toEqual(await held("src", theirs));
  const sizes = await held("copy", theirs);
  expect(sizes.filter((size) => size !== undefined)).toEqual([]);
});

test("forkRun copies a blob only under the new run's lease and once the new run is known to have no log: a fork into a run whose lease another holds, or that has a log, copies no blob [fork.blobs.under-lease]", async () => {
  const { put, ...ports } = stores();
  const { hub } = memoryHub({ ports, spill: { over: 0 } });
  const states = { forget: () => {} };
  const node = { ports, executorId: "node", spill: { over: 0 }, states };
  await call(hub, "POST", "/runs", start("src"));
  await call(hub, "POST", "/runs", start("taken", "other"));
  const lease = { runId: "held", executorId: "another", ttlMs: 60_000 };
  expect((await ports.lease.acquire(lease)).ok).toBe(true);
  put.length = 0;
  const into = (runId: string): ReturnType<typeof forkRun> =>
    forkRun(node, { from: "src", through: 1, runId });
  expect(await into("taken")).toMatchObject({
    ok: false,
    error: { code: "run-exists" },
  });
  expect((await into("held")).ok).toBe(false);
  expect(put).toEqual([]);
});

test("a hub given `ids` mints with it the id of a run started with none, of the `run.started` it appends and of an input sent with none [hub.shape.ids]", async () => {
  let n = 0;
  const { hub, ports } = memoryHub({
    ids: () => `minted-${String((n += 1))}`,
  });
  const body = { directorRef: "p", trigger: { type: "manual", payload: null } };
  const started = await call<{ runId: string }>(hub, "POST", "/runs", body);
  const { runId } = started.body;
  await call(hub, "POST", `/runs/${runId}/cancel`, { reason: "enough" });
  const [event] = await ports.logStore.read({ runId });
  const signal = new AbortController().signal;
  const [cancel] = await ports.inbox.pull({ runId, max: 1 }, signal);
  const ids = [runId, event?.id ?? "", cancel?.data.inputId ?? ""];
  expect(ids.map((id) => /^minted-\d+$/u.test(id))).toEqual([true, true, true]);
  expect(new Set(ids).size).toBe(3);
});
