// The remote binding carries the executor's operations and nothing else
// (rules `op.binding.*`): `work.identity` answers an executor's own credential,
// and a node's own operation is no remote operation for anyone.

import { expect, test } from "bun:test";
import {
  acquire,
  answerOf,
  call,
  EXEC,
  EXECUTOR,
  live,
  memoryHub,
  served,
  start,
} from "./index.ts";

test("`connect(token)` answers `{ endpoint, token, fetch }`, its `fetch` the hub's and its `endpoint`, `http://localhost`, naming no socket: a call made with them reaches the hub in the same process as the token's holder [hub.shape.connect]", async () => {
  const { hub } = memoryHub();
  const reach = hub.connect(EXECUTOR);
  expect(reach).toEqual({
    endpoint: "http://localhost",
    token: EXECUTOR,
    fetch: hub.fetch,
  });
  const identity = await reach.fetch(`${reach.endpoint}/work/identity`, {
    method: "POST",
    headers: { authorization: `Bearer ${reach.token}` },
  });
  expect(await identity.json()).toEqual({ executorId: EXEC, serves: ["*"] });
});

test("two processes presenting one credential are one executor to the door and to the lease: one, in the hub's process, renews and releases the lease the other acquired over a socket [hub.auth.one-credential]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const server = served(hub);
  const acquired = await answerOf<{ lease: number }>(
    await fetch(`${server.url}/ports/lease/acquire`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${EXECUTOR}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ runId, executorId: EXEC, ttlMs: 60_000 }),
    }),
  );
  await server.stop();
  const { lease } = acquired.body;
  const renew = { runId, lease, ttlMs: 60_000 };
  const renewed = await call(
    hub,
    "POST",
    "/ports/lease/renew",
    renew,
    EXECUTOR,
  );
  expect(renewed.body).toMatchObject({ ok: true });
  await call(hub, "POST", "/ports/lease/release", { runId, lease }, EXECUTOR);
  expect(await acquire(hub, runId)).toBeGreaterThan(lease);
});

test("the door judges a call by facts read from the stores, the run's `run.started` and head from its log and the live lease from `lease.holder`: a hub process that saw neither written answers a run its caller does not serve 404 and a renew of a lease another executor holds `LeaseLost` [hub.auth.door.facts]", async () => {
  const first = memoryHub();
  const runId = await start(first.hub, "deployer");
  const theirs = { runId, executorId: "other", ttlMs: 60_000 };
  const held = await first.ports.lease.acquire(theirs, live());
  if (!held.ok) throw new Error("the lease is held");
  const device = {
    id: "device",
    token: "device-token-0123",
    serves: ["dev/*"],
  };
  const { hub } = memoryHub({ ports: first.ports, executors: [device] });
  const read = { runId };
  expect(
    (await call(hub, "POST", "/ports/log-store/read", read, device.token))
      .status,
  ).toBe(404);
  const renew = { runId, lease: held.lease, ttlMs: 60_000 };
  expect(
    (await call(hub, "POST", "/ports/lease/renew", renew, EXECUTOR)).body,
  ).toEqual({ ok: false, error: "LeaseLost" });
  expect(
    (await call(hub, "POST", "/ports/log-store/head", read, EXECUTOR)).body,
  ).toBe(1);
});
