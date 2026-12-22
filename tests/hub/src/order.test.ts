import { createBlobsMemory } from "@corbits-experimental/core-protocol";
// What a hub does with an append, in order (rules `hub.duties.*`): authenticate, parse,
// the door's rules, the node's spilling, then its seal, and only then the
// store. Nothing a later step would refuse is sealed, nothing refused
// reaches the store, and what is sealed is what is stored.

import { expect, test } from "bun:test";
import type {
  IntegrityScheme,
  LogStore,
} from "@corbits-experimental/core-protocol";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  acquire,
  appendAs,
  call,
  event,
  EXECUTOR,
  memoryHub,
  memoryPorts,
  OPERATOR,
  start,
} from "./index.ts";

// A hub over memory stores, its scheme and its store writing to `steps`
// each time it seals and each time it is handed events.
function recorded(steps: string[]) {
  // Links each event to nothing in particular: the order is what is under
  // test, not the chain.
  const scheme: IntegrityScheme = {
    id: "order",
    seal: (_head, events) => {
      steps.push("seal");
      return Promise.resolve(events.map((e) => ({ ...e, prev: "order-0" })));
    },
    verify: (_head, events) =>
      Promise.resolve({ ok: true, signers: events.map(() => "") }),
  };
  const ports = memoryPorts();
  const logStore: LogStore = {
    ...ports.logStore,
    append: (req, signal) => {
      if (req.events.length > 0) steps.push("append");
      return ports.logStore.append(req, signal);
    },
  };
  return memoryHub({
    ports: { ...ports, logStore, blobs: createBlobsMemory() },
    integrity: scheme,
    spill: { over: 1_000 },
  });
}

test("a hub authenticates, parses, applies the door's rules and spills before it seals, and seals before it stores; nothing it refuses on the way is sealed or reaches the store [hub.auth.append.order][hub.auth.append.refused-unsealed][integrity.seals.store][integrity.covers.seq][blob.spill.before-seal]", async () => {
  const steps: string[] = [];
  const { hub } = recorded(steps);
  const runId = await createHubClient(hub.connect(OPERATOR)).start("p");
  await appendAs(hub, runId, []);
  const lease = await acquire(hub, runId);
  steps.length = 0;
  const append = (events: unknown[], token = EXECUTOR) =>
    call(
      hub,
      "POST",
      "/ports/log-store/append",
      { runId, expectedSeq: 2, lease, events },
      token,
    );
  const big = event(runId, lease, "run.completed", {
    output: { ref: `text:${"x".repeat(2_000)}` },
  });
  const statuses = [
    (await append([{ malformed: true }], "no-such-token")).status,
    (await append([{ malformed: true }])).status,
    (await append([{ ...big, prev: "order-0" }])).status,
  ];
  expect([statuses, steps]).toEqual([[401, 400, 403], []]);
  expect(await append([big])).toEqual({
    status: 200,
    body: { ok: true, head: 3 },
  });
  expect(steps).toEqual(["seal", "append"]);
  const stored = await createHubClient(hub.connect(OPERATOR)).events(runId, {
    stored: true,
  });
  expect(stored.at(-1)?.blobs?.[0]?.path).toBe("/output/ref");
});

test("a request that fails its schema is answered 400 and the port is not called; an append's answer is the store's result and carries none of the events as stored; a fencing append that omits `expectedSeq` reaches the store without one [op.request.parsed][integrity.door.answer][op.request.expected-seq-omitted]", async () => {
  const ports = memoryPorts();
  const seen: { request: object; result: unknown }[] = [];
  const logStore: LogStore = {
    ...ports.logStore,
    append: async (request, signal) => {
      const result = await ports.logStore.append(request, signal);
      seen.push({ request, result });
      return result;
    },
  };
  const { hub } = memoryHub({ ports: { ...ports, logStore } });
  const runId = await start(hub);
  const lease = await acquire(hub, runId);
  const path = "/ports/log-store/append";
  const events = [
    event(runId, lease, "director.resolved", {
      directorRef: "p",
      directorHash: "sha256-p",
    }),
  ];
  seen.length = 0;
  const malformed = { runId, expectedSeq: 1, lease, events: [{ kind: 1 }] };
  expect((await call(hub, "POST", path, malformed, EXECUTOR)).status).toBe(400);
  expect(seen).toEqual([]);
  const appended = await call(
    hub,
    "POST",
    path,
    { runId, expectedSeq: 1, lease, events },
    EXECUTOR,
  );
  expect(appended).toEqual({ status: 200, body: seen[0]?.result });
  expect(appended.body).toEqual({ ok: true, head: 2 });
  const fence = { runId, lease, events: [] };
  expect((await call(hub, "POST", path, fence, EXECUTOR)).status).toBe(200);
  expect(seen[1]?.request).toEqual(fence);
});
