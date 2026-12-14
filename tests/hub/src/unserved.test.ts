// A run's work no executor takes within its bound, settled by the hub as
// its node (rules `run.unserved.*`): by whichever hub process looks
// first, for a child whose worker died holding it, and never for a run that
// waits on nobody.

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  CANCEL_SCHEDULE_TO_START_MS,
  type Event,
  type RunId,
} from "@corbits-experimental/core-protocol";
import {
  appendAs,
  call,
  claim,
  clocked,
  event,
  live,
  memoryHub,
  OPERATOR,
  start,
  type TestHub,
} from "./index.ts";

const executors = [
  {
    id: "gpu",
    token: "gpu-executor-token-0123456789",
    serves: ["*"],
    pools: ["gpu"],
  },
];

const kinds = async (hub: TestHub["hub"], runId: RunId): Promise<string[]> =>
  (await call<Event[]>(hub, "GET", `/runs/${runId}/events`)).body.map(
    (e) => e.kind,
  );

// Takes the run's lease as a worker of `executorId` that then dies, its
// lease running out after `ttlMs`, having appended `held` under it.
async function diesHolding(
  { ports }: TestHub,
  runId: RunId,
  executorId: string,
  held: readonly [string, unknown][],
  ttlMs = 50,
): Promise<void> {
  const taken = await ports.lease.acquire({ runId, executorId, ttlMs }, live());
  if (!taken.ok) throw new Error(`lease on ${runId} is held`);
  const { lease } = taken;
  const expectedSeq = await ports.logStore.head({ runId }, live());
  const events = held.map(([kind, data]) => ({
    ...event(runId, lease, kind, data),
    actor: { executorId, lease },
  }));
  const appended = await ports.logStore.append(
    { runId, expectedSeq, lease, events },
    live(),
  );
  if (!appended.ok) throw new Error(appended.error);
}

test("two hub processes settle the same run: one ends it, and its log holds one end [run.unserved.settle.judges-again]", async () => {
  const clock = clocked();
  const first = memoryHub({ executors, clock: clock.now });
  let n = 0;
  const second = memoryHub({
    executors,
    clock: clock.now,
    ports: first.ports,
    ids: () => {
      n += 1;
      return `second-${String(n)}`;
    },
  });
  const runId = await start(first.hub, "train", {
    pool: "gpu",
    scheduleToStartMs: 100,
  });
  clock.pass(150);
  await Promise.all([claim(first.hub), claim(second.hub)]);
  expect(await kinds(first.hub, runId)).toEqual(["run.started", "run.failed"]);
  expect(await kinds(second.hub, runId)).toEqual(["run.started", "run.failed"]);
  await Promise.all([claim(first.hub), claim(second.hub)]);
  expect(await kinds(first.hub, runId)).toEqual(["run.started", "run.failed"]);
});

test("a bounded run left idle survives its worker's restart, and is offered again", async () => {
  const clock = clocked();
  const rig = memoryHub({ clock: clock.now });
  const { hub } = rig;
  const runId = await start(hub, "train", { scheduleToStartMs: 100 });
  await appendAs(hub, runId, []);
  // The worker lingers on the idle run, holding its lease, and is killed.
  await diesHolding(rig, runId, "exec", []);
  clock.pass(300);
  expect(await claim(hub)).toEqual([runId]);
  expect(await kinds(hub, runId)).toEqual(["run.started", "director.resolved"]);
});

test("a cancelled run with no bound of its own, in a pool no worker serves, ends within `CANCEL_SCHEDULE_TO_START_MS`: `eraseRuns` given `cancel` cancels a live run, settles it each time it asks to erase it, and returns once it has ended and is erased [hub.erase.settles][run.unserved.when.routes][run.unserved.when.routes.http][hub.erase-runs.live]", async () => {
  const clock = clocked();
  const { hub } = memoryHub({
    executors,
    clock: clock.now,
    spill: { over: 0 },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const runId = await client.start("train", {
    input: null,
    labels,
    pool: "gpu",
  });
  const cancel = { reason: "erasure request" };
  await client.cancel(runId, cancel);
  clock.pass(CANCEL_SCHEDULE_TO_START_MS);
  expect(await client.eraseRuns({ labels, cancel })).toEqual({
    erased: [runId],
    refused: [],
  });
  const ended = await call<Event[]>(hub, "GET", `/runs/${runId}/events`);
  expect(ended.body.map((e) => e.kind)).toContain("run.cancelled");
});

test("a cancelled run in a pool no worker serves is deleted too: `deleteRuns` given `cancel` settles it each time it asks to delete it, and returns once it has ended and is deleted [hub.erase.settles][run.unserved.when.routes][run.unserved.when.routes.http][hub.delete-runs.live]", async () => {
  const clock = clocked();
  const { hub } = memoryHub({ executors, clock: clock.now });
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const runId = await client.start("train", {
    input: null,
    labels,
    pool: "gpu",
  });
  // The cancel `deleteRuns` sends finds the run within its bound, so only
  // a later delete can settle it.
  const deleting = client.deleteRuns({
    labels,
    cancel: { reason: "erasure request" },
  });
  await Bun.sleep(20);
  clock.pass(CANCEL_SCHEDULE_TO_START_MS);
  expect(await deleting).toEqual({ deleted: [runId], refused: [] });
  const gone = await call(hub, "GET", `/runs/${runId}`);
  expect(gone.status).toBe(404);
});
