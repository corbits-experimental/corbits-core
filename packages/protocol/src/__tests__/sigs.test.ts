import { expect, test } from "bun:test";
import { mapBlobs } from "../conformance/cases/executor-versions.ts";
import { FORMAT, spillEvents, startRequest, type Event } from "../index.ts";

// Where the format takes `sigs` and `principal`, and that no view carries
// signatures, is in conformance/parse/ and conformance/reads/. What is left
// here is the TypeScript client's builder and a spill through a blob store.

const ed25519 = { key: `ed25519-${"A".repeat(43)}=`, sig: "B".repeat(88) };
// The sizes an ML-DSA-65 key and signature take as they travel.
const mldsa65 = {
  key: `mldsa65-${Buffer.alloc(1952, 1).toString("base64")}`,
  sig: Buffer.alloc(3309, 2).toString("base64"),
};

const envelope = {
  v: FORMAT,
  runId: "r",
  seq: 1,
  id: "e1",
  at: "2026-12-10T10:00:00.000Z",
  actor: { executorId: "x", lease: 1 },
};
const trigger = { type: "manual", payload: { order: "bolts" } };
const started = (data: object): unknown => ({
  ...envelope,
  kind: "run.started",
  data: { directorRef: "d", trigger, ...data },
});
const input = (kind: string, data: object): unknown => ({
  ...envelope,
  seq: 2,
  kind,
  data: { inputId: "i", ...data },
});
const signal = (data: object) =>
  input("input.signal", {
    signalName: "go",
    signalId: "s",
    payload: null,
    ...data,
  });
const module = (data: object) =>
  input("input.payments:refund", { data: {}, ...data });

// `startRequest` is the TypeScript client's builder of a body.
test("a start request sends what its options sign", () => {
  const sigs = [ed25519];
  expect(startRequest("d", { input: 1, principal: "p", sigs })).toEqual({
    directorRef: "d",
    trigger: { type: "manual", payload: 1 },
    principal: "p",
    sigs,
  });
});

test("signatures (`sigs`) are in no value position and never spilled: with every payload in blobs they stay in the event, where erasing the run leaves them [value.positions.sigs]", async () => {
  const sigs = [ed25519, mldsa65];
  const signed = { principal: "p", sigs };
  const events = [
    started(signed),
    signal({ ...signed, payload: { order: "bolts" } }),
    module({ ...signed, data: { order: "bolts" } }),
  ] as Event[];
  const stored = await spillEvents(mapBlobs(), "r", events, { over: 0 });
  expect(stored.map((e) => e.blobs?.map(({ path }) => path))).toEqual([
    ["/trigger/payload"],
    ["/payload"],
    ["/data"],
  ]);
  for (const event of stored) expect(event.data).toMatchObject({ sigs });
});
