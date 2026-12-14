// What a hub stores of an append is JSON whatever codec carried it
// (rules `wire.stored.*`): the same log, the same payload spilled, measured as its
// JSON and held as its JSON.

import { expect, test } from "bun:test";
import {
  cborCodec,
  createBlobsMemory,
  createRemotePorts,
  jsonCodec,
  readAll,
  type Codec,
  type Event,
} from "@corbits-experimental/core-protocol";
import {
  clocked,
  event,
  EXEC,
  EXECUTOR,
  live,
  memoryHub,
  memoryPorts,
  start,
} from "./index.ts";

// 1,202 bytes as JSON, each quote escaped, and 603 as CBOR.
const quotes = '"'.repeat(600);
const OVER = 1000;

const unnamed = (stored: Event) => ({
  ...stored,
  blobs: stored.blobs?.map(({ path, size }) => ({ path, size })),
});

// A run's log, and the content of the blob its last event names, after an
// executor appended `quotes` as a payload in `codec`. A blob's name hashes
// a random salt, so the names are left out.
async function storedBy(codec: Codec) {
  const blobs = createBlobsMemory();
  const clock = clocked();
  const { hub, ports } = memoryHub({
    ports: { ...memoryPorts(clock.now), blobs },
    spill: { over: OVER },
    clock: clock.now,
  });
  await using _ = hub;
  const runId = await start(hub);
  await using remote = createRemotePorts({ ...hub.connect(EXECUTOR), codec });
  const acquire = { runId, executorId: EXEC, ttlMs: 60_000 };
  const held = await remote.lease.acquire(acquire);
  if (!held.ok) throw new Error("the lease is held");
  const { lease } = held;
  const resolved = { directorRef: "p", directorHash: "sha256-test" };
  // Each with the id and time the other hub's will have.
  const made = (id: string, kind: string, data: unknown) => ({
    ...event(runId, lease, kind, data),
    id,
    at: clock.at(0),
  });
  const events = [
    made("ev-a", "director.resolved", resolved),
    made("ev-b", "run.failed", { error: { message: quotes } }),
  ];
  const append = { runId, expectedSeq: 1, lease, events };
  expect(await remote.logStore.append(append)).toMatchObject({ ok: true });
  const log = await ports.logStore.read({ runId }, live());
  const named = log.at(-1)?.blobs?.[0]?.blob ?? "";
  const spilled = await blobs.get({ runId, blob: named }, live());
  const content =
    spilled && new TextDecoder().decode(await readAll(spilled.bytes));
  return { log: log.map((stored) => unnamed(stored)), content };
}

test("what is hashed, measured and stored of an append is its JSON whatever codec carried it: an event appended in CBOR is stored as the same event appended in JSON, a payload whose JSON is over the spill threshold and whose CBOR is under it leaves the log, and the blob it names has the size of its JSON text and holds that text [wire.stored.json]", async () => {
  expect(cborCodec.encode(quotes).length).toBeLessThan(OVER);
  const json = await storedBy(jsonCodec);
  const cbor = await storedBy(cborCodec);
  expect(cbor).toEqual(json);
  expect(cbor.content).toBe(JSON.stringify(quotes));
  expect(cbor.log.at(-1)).toMatchObject({
    kind: "run.failed",
    data: { error: { message: "" } },
    blobs: [{ path: "/error/message", size: 1202 }],
  });
});
