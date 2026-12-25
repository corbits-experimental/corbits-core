// Held claims that must stay pending while time passes (rules
// `hub.claim.*`), which a conversation cannot state: one answers only
// once a run it may take is offerable, and a start no executor took in
// time is failed on the claim path while the claim still waits. The rest
// is data (conformance hub/http-held.jsonl).

import { expect, test } from "bun:test";
import type { Event, RunId } from "@corbits-experimental/core-protocol";
import {
  call,
  EXECUTOR,
  memoryHub,
  memoryPorts,
  request,
  start,
  answerOf,
} from "./index.ts";

const GPU = "gpu-executor-token-0123456789";
const executors = [{ id: "gpu", token: GPU, serves: ["*"], pools: ["gpu"] }];

type Hub = ReturnType<typeof memoryHub>["hub"];

// A claim the hub may hold for `waitMs`, as `token`'s holder, cut short
// by `signal`.
async function heldClaim(
  hub: Hub,
  waitMs: number,
  token = EXECUTOR,
  signal?: AbortSignal,
): Promise<{ status: number; body: { runIds?: RunId[] } }> {
  const body = { format: 1, max: 10, waitMs };
  return answerOf(
    await hub.fetch(request("POST", "/work/claim", body, token, signal)),
  );
}

const settledWithin = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise.then((value) => ({ value })),
    Bun.sleep(ms).then(() => "pending" as const),
  ]);

test("a held claim answers once a run it may take is started, and never for one it cannot reach [op.claim.wait][op.claim.wait.reach]", async () => {
  const { hub } = memoryHub({ executors });
  const claimed = heldClaim(hub, 5_000);
  await Bun.sleep(20);
  await start(hub, "train", { pool: "gpu" });
  expect(await settledWithin(claimed, 200)).toBe("pending");
  const runId = await start(hub, "train");
  const answered = await settledWithin(claimed, 1_000);
  expect(answered).toEqual({ value: { status: 200, body: expect.anything() } });
  expect((await claimed).body.runIds).toEqual([runId]);
  await hub[Symbol.asyncDispose]();
});

test("a held claim answers once a run another claim was offered comes off its hold, though no store changed [hub.claim.hold.wakes]", async () => {
  const { hub } = memoryHub({ executors });
  const runId = await start(hub, "train");
  expect((await heldClaim(hub, 0)).body.runIds).toEqual([runId]);
  const claimed = heldClaim(hub, 5_000, GPU);
  expect(await settledWithin(claimed, 200)).toBe("pending");
  expect(await settledWithin(claimed, 2_000)).toEqual({
    value: { status: 200, body: { runIds: [runId] } },
  });
});

test("a start no executor takes within scheduleToStartMs is failed by the node, on a held claim that cannot take it and looks again when the bound runs out, though no store changes [run.unserved.when.claim][run.unserved.when.claim.http][hub.claim.wait.bound]", async () => {
  const { hub } = memoryHub({ executors });
  const runId = await start(hub, "train", {
    pool: "gpu",
    scheduleToStartMs: 100,
  });
  const stop = new AbortController();
  const claimed = heldClaim(hub, 5_000, EXECUTOR, stop.signal);
  await Bun.sleep(400);
  const { body } = await call<Event[]>(hub, "GET", `/runs/${runId}/events`);
  expect(body.map(({ kind, actor }) => [kind, actor.executorId])).toEqual([
    ["run.started", "hub"],
    ["run.failed", "hub"],
  ]);
  expect(body[1]?.data).toEqual({
    error: {
      code: "schedule-to-start-exceeded",
      message: `no executor took up run ${runId}'s work within 100 ms`,
    },
  });
  expect(await settledWithin(claimed, 10)).toBe("pending");
  stop.abort();
  await claimed.catch(() => {});
});

test("a held claim does not look again and again while a run it cannot take waits under a bound of 30 days", async () => {
  const ports = memoryPorts();
  let looks = 0;
  const inbox = {
    ...ports.inbox,
    waiting: (...asked: Parameters<typeof ports.inbox.waiting>) => {
      looks += 1;
      return ports.inbox.waiting(...asked);
    },
  };
  const { hub } = memoryHub({ executors, ports: { ...ports, inbox } });
  const scheduleToStartMs = 30 * 86_400_000;
  await start(hub, "train", { pool: "gpu", scheduleToStartMs });
  looks = 0;
  expect((await heldClaim(hub, 100)).body.runIds).toEqual([]);
  expect(looks).toBeLessThan(5);
  await hub[Symbol.asyncDispose]();
});
