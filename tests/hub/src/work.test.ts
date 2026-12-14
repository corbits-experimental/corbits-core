import { expect, spyOn, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import type { HubPorts } from "@corbits-experimental/core-hub";
import {
  acquire,
  appendAs,
  call,
  claim,
  event,
  EXECUTOR,
  live,
  memoryHub,
  memoryPorts,
  request,
  start,
} from "./index.ts";

const RESOLVED = { directorRef: "p", directorHash: "sha256-p" };

test("an append stands when its duties fail and is answered owed without the cause, which the hub tells its `onError` with the run id, as it does when a claim serves them again [port.log.owed.node][hub.shape.on-error][hub.duties.cause]", async () => {
  const stderr = spyOn(console, "error").mockImplementation(() => {});
  const stores = memoryPorts();
  const { inbox } = stores;
  const ports: HubPorts = {
    ...stores,
    inbox: {
      ...inbox,
      push: (req, signal) =>
        "notBefore" in req
          ? Promise.reject(new Error("inbox down"))
          : inbox.push(req, signal),
    },
  };
  const { hub } = memoryHub({ ports });
  const runId = await start(hub);
  const lease = await acquire(hub, runId);
  const at = new Date().toISOString();
  const events = [
    event(runId, lease, "director.resolved", RESOLVED),
    event(runId, lease, "timer.set", { timerId: "t", at }),
  ];
  const appended = await call(
    hub,
    "POST",
    "/ports/log-store/append",
    { runId, expectedSeq: 1, lease, events },
    EXECUTOR,
  );
  expect(appended.body).toEqual({ ok: true, head: 3, owed: true });
  const stored = await ports.logStore.read({ runId }, live());
  expect(stored.map((e) => e.kind)).toEqual([
    "run.started",
    "director.resolved",
    "timer.set",
  ]);
  expect(stderr).toHaveBeenCalledWith(`hub: run ${runId}: inbox down`);
  // Left unfinished, the run is offered only once its duties are redone.
  stderr.mockClear();
  const release = { runId, lease, unfinished: true };
  await call(hub, "POST", "/ports/lease/release", release, EXECUTOR);
  expect(await claim(hub)).toEqual([]);
  expect(stderr).toHaveBeenCalledWith(`hub: run ${runId}: inbox down`);
  stderr.mockRestore();
});

test("a claim never visits the live runs: the store calls it makes do not grow with the runs that have nothing to do [hub.claim.no-live-visit]", async () => {
  const calls = { count: 0 };
  const counted = <T extends object>(port: T): T =>
    new Proxy(port, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.count += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const ports: HubPorts = {
    logStore: counted(createLogStoreMemory()),
    lease: counted(createLeaseMemory()),
    inbox: counted(createInboxMemory()),
  };
  const { hub } = memoryHub({ ports });
  const costOfClaim = async (runs: number): Promise<number> => {
    const idle = async (): Promise<void> => {
      await appendAs(hub, await start(hub), [["checkpoint", { message: "" }]]);
    };
    await Promise.all(Array.from({ length: runs }, idle));
    calls.count = 0;
    expect(await claim(hub)).toEqual([]);
    return calls.count;
  };
  const few = await costOfClaim(3);
  expect(await costOfClaim(60)).toBe(few);
});

test("an aborted long-polling pull ends its port call and is answered 499 [op.pull.aborts][op.answer.caller-gone][hub.answers.own#abandoned]", async () => {
  const { hub } = memoryHub();
  const abort = new AbortController();
  const started = Date.now();
  const pulled = hub.fetch(
    request(
      "POST",
      "/ports/inbox/pull",
      { runId: "r1", max: 5, waitMs: 10_000 },
      undefined,
      abort.signal,
    ),
  );
  await Bun.sleep(20);
  abort.abort();
  const response = await pulled;
  expect(response.status).toBe(499);
  expect(Date.now() - started).toBeLessThan(2_000);
});

test("a hub process holds nothing at boot and folds on request: its next claim offers a run another hub process started, and offers it again once another hub process took an input for it [hub.claim.any-process][hub.state.boot]", async () => {
  const first = memoryHub();
  expect(await claim(first.hub)).toEqual([]);
  const second = memoryHub({ ports: first.ports, ids: () => "elsewhere" });
  const runId = await start(second.hub);
  expect(await claim(first.hub)).toEqual([runId]);
  // Taken and released with no work left, the run is offered to no claim.
  await appendAs(first.hub, runId, []);
  expect(await claim(first.hub)).toEqual([]);
  const sent = await call(second.hub, "POST", `/runs/${runId}/inputs`, {
    kind: "input.message",
    data: { inputId: "m-1", message: { content: "go" } },
  });
  expect(sent.status).toBe(202);
  expect(await claim(first.hub)).toEqual([runId]);
});
