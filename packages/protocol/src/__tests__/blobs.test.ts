// Spilling at the writer and filling at the reader, over
// a blob store that is a map.

import { expect, test } from "bun:test";
import {
  bytes,
  createBlobsMemory,
  filledLog,
  fillEvents,
  putInto,
  spillEvents,
  tooLarge,
  withBytes,
  withSpill,
  type BlobEntry,
  type Blobs,
  type LogStore,
} from "../index.ts";
import { mapBlobs } from "../conformance/cases/executor-versions.ts";

const runId = "run-blobs";
interface Signal {
  readonly kind: string;
  readonly data: { readonly payload: unknown };
  readonly blobs?: BlobEntry[];
}

const signal = (payload: unknown): Signal => ({
  kind: "input.signal",
  data: {
    inputId: "i",
    signalId: "s",
    signalName: "n",
    payload,
  } as Signal["data"],
});

test("`spillEvents` empties a payload over the threshold and names its blob, and `fillEvents` puts back each spilled value whose blob is held, listing none absent [blob.spill.over][reading.fill]", async () => {
  const blobs = mapBlobs();
  const value = { text: "x".repeat(100) };
  const [stored] = await spillEvents(blobs, runId, [signal(value)], {
    over: 50,
  });
  expect(stored?.data.payload).toEqual({});
  expect(stored?.blobs).toMatchObject([{ path: "/payload" }]);
  const filled = await fillEvents(blobs, runId, [stored!]);
  expect(filled.events[0]?.data.payload).toEqual(value);
  expect(filled.absent).toEqual([]);
});

test("a payload at or under the threshold stays in its event [blob.spill.under-stays]", async () => {
  const blobs = mapBlobs();
  const event = signal("short");
  expect(await spillEvents(blobs, runId, [event], { over: 50 })).toEqual([
    event,
  ]);
  expect(blobs.held.size).toBe(0);
});

test("one value spilled twice has two names, so a name says nothing of its value [blob.name]", async () => {
  const blobs = mapBlobs();
  const twice = [signal("same value"), signal("same value")];
  const stored = await spillEvents(blobs, runId, twice, { over: 0 });
  const [a, b] = stored.map((e) => e.blobs?.[0]?.blob);
  expect(a).not.toBe(b);
});

test("a value whose blob is gone stays empty and is listed absent with its path and, for an event of a log, its seq [reading.absent][reader.blobs.absent]", async () => {
  const blobs = mapBlobs();
  const stored = await spillEvents(blobs, runId, [signal("gone")], {
    over: 0,
  });
  await blobs.delete({ runId });
  const filled = await fillEvents(blobs, runId, stored);
  expect(filled.events).toEqual(stored);
  expect(filled.absent).toEqual([
    {
      kind: "input.signal",
      path: "/payload",
      blob: stored[0]!.blobs![0]!.blob,
    },
  ]);
  const logged = [{ ...stored[0]!, seq: 4 }];
  expect((await fillEvents(blobs, runId, logged)).absent).toMatchObject([
    { seq: 4, path: "/payload" },
  ]);
});

test("`fillEvents` throws on a blob whose stored form does not hash to its name [reading.fill.hash]", async () => {
  const blobs = mapBlobs();
  const stored = await spillEvents(blobs, runId, [signal("real")], {
    over: 0,
  });
  for (const id of blobs.held.keys()) {
    blobs.held.set(id, new TextEncoder().encode('0123456789abcdef"forged"'));
  }
  await expect(fillEvents(blobs, runId, stored)).rejects.toThrow(
    "is not the bytes it names",
  );
});

test("`tooLarge(event, over?, room?)` says why an event would be over `MAX_EVENT_BYTES` as stored, counted with its payloads over `over` spilled when `over` is given, and answers `undefined` for one that is not [value.too-large]", () => {
  const large = signal("x".repeat(300_000));
  expect(tooLarge(large)).toContain(
    "over the 262144 an event may be: give the node a blob store",
  );
  expect(tooLarge(large, 16_384)).toBeUndefined();
  expect(tooLarge(signal("small"))).toBeUndefined();
  expect(tooLarge(signal("é".repeat(140_000)))).toContain("is 280");
});

test("`withSpill` deletes the blobs it put for an append the store refused, and the retry spills anew under a new name [erase.own.with-spill]", async () => {
  const raw = createBlobsMemory();
  const put: string[] = [];
  const blobs: Blobs = {
    ...raw,
    put: async (req, abort) => {
      const answer = await raw.put(req, abort);
      put.push(answer.blob);
      return answer;
    },
  };
  // A store whose head moved on: every append is a sequence conflict.
  const moved = {
    read: () => Promise.resolve([]),
    append: () => Promise.resolve({ ok: false, error: "SequenceConflict" }),
  } as unknown as LogStore;
  const event = { ...signal({ text: "x".repeat(100) }), runId, v: 1 };
  const req = { runId, expectedSeq: 1, lease: 1, events: [event] };
  const store = withSpill(moved, blobs, { over: 50 });
  const appended = await store.append(req as never);
  expect(appended).toEqual({ ok: false, error: "SequenceConflict" });
  expect(put).toHaveLength(1);
  expect(await raw.stat({ runId, ids: put })).toEqual([undefined]);
  await store.append(req as never);
  expect(put).toHaveLength(2);
  expect(put[1]).not.toBe(put[0]);
});

test("`withSpill` deletes the blob it put for a spill whose next put then failed, and appends nothing [erase.own.with-spill]", async () => {
  const raw = createBlobsMemory();
  const put: string[] = [];
  const first = Promise.withResolvers<void>();
  let asked = 0;
  const blobs: Blobs = {
    ...raw,
    put: async (req, abort) => {
      asked += 1;
      if (asked === 2) {
        await first.promise;
        throw new Error("the store is full");
      }
      const answer = await raw.put(req, abort);
      put.push(answer.blob);
      queueMicrotask(first.resolve);
      return answer;
    },
  };
  const appends: unknown[] = [];
  const log = {
    read: () => Promise.resolve([]),
    append: (req: unknown) => Promise.resolve(appends.push(req)),
  } as unknown as LogStore;
  const event = { ...signal({ text: "x".repeat(100) }), runId, v: 1 };
  const req = { runId, expectedSeq: 1, lease: 1, events: [event, event] };
  const appending = withSpill(log, blobs, { over: 50 }).append(req as never);
  await expect(appending).rejects.toThrow("the store is full");
  expect(appends).toEqual([]);
  expect(await raw.stat({ runId, ids: put })).toEqual([undefined]);
});

// A log store that keeps what it is given, and answers ok.
function keeping(): LogStore & { readonly appended: Signal[][] } {
  const appended: Signal[][] = [];
  return {
    appended,
    read: () => Promise.resolve([]),
    append: (req: { events: Signal[] }) => {
      appended.push(req.events);
      return Promise.resolve({ ok: true, seq: req.events.length });
    },
  } as unknown as LogStore & { readonly appended: Signal[][] };
}

test("a writer's append taken through `withSpill(store, blobs, spill?)` is stored with every payload whose JCS is over `SpillOptions.over` bytes in the run's blobs, each blob stored as 16 bytes (`SALT_BYTES`) then the value's JCS [blob.spill.over][blob.salt]", async () => {
  const blobs = mapBlobs();
  const log = keeping();
  const events = [
    { ...signal("x".repeat(100)), runId, v: 1 },
    { ...signal("short"), runId, v: 1 },
  ];
  const req = { runId, expectedSeq: 1, lease: 1, events };
  await withSpill(log, blobs, { over: 50 }).append(req as never);
  const [[large, small] = []] = log.appended;
  expect(large?.data.payload).toBe("");
  expect(large?.blobs).toMatchObject([{ path: "/payload", size: 102 }]);
  const held = blobs.held.get(large?.blobs?.[0]?.blob ?? "");
  expect(new TextDecoder().decode(held?.subarray(16))).toBe(
    `"${"x".repeat(100)}"`,
  );
  expect(small?.data.payload).toBe("short");
});

test('`withSpill` answers an append holding an event too large even with its payloads spilled `{ ok: false, error: "TooLarge", index }`, the index of the first such event, before it spills anything: nothing is written and no blob put [value.too-large.append]', async () => {
  const blobs = mapBlobs();
  const log = keeping();
  // Not a payload, so no threshold takes it out of its event.
  const wide = { ...signal("small"), runId, pad: "x".repeat(300_000) };
  const spillable = { ...signal("x".repeat(100)), runId };
  const events = [spillable, wide, wide];
  const req = { runId, expectedSeq: 1, lease: 1, events };
  const answer = await withSpill(log, blobs, { over: 50 }).append(req as never);
  expect(answer).toEqual({ ok: false, error: "TooLarge", index: 1 });
  expect(log.appended).toEqual([]);
  expect(blobs.held.size).toBe(0);
});

test("at a spilled value's `path` the event holds the empty value of the value's JSON type: `\"\"` for a string, `[]` for an array, `{}` for an object [blob.entry.empty]", async () => {
  const blobs = mapBlobs();
  const values = ["text", [1, 2], { a: 1 }];
  const stored = await spillEvents(
    blobs,
    runId,
    values.map((value) => signal(value)),
    {
      over: 0,
    },
  );
  expect(stored.map((e) => e.data.payload)).toEqual(["", [], {}]);
});

test("the node lists every bytes descriptor an event holds in the event's `blobs` with its `mediaType`, and `fillEvents` leaves the descriptor where it is, never filled back [blob.bytes.listed][blob.bytes.never-filled]", async () => {
  const blobs = mapBlobs();
  const pending = { image: bytes(new Uint8Array([1, 2, 3]), "image/png") };
  const payload = await withBytes(pending, putInto(blobs, runId));
  const { blob } = payload.image;
  const [stored] = await spillEvents(blobs, runId, [signal(payload)], {
    over: 0,
  });
  expect(stored?.blobs).toContainEqual({
    path: "/payload",
    blob,
    size: 3,
    mediaType: "image/png",
  });
  expect(stored?.data.payload).toEqual({});
  const filled = await fillEvents(blobs, runId, [stored!]);
  expect(filled.events[0]?.data.payload).toEqual({
    image: { blob, size: 3, mediaType: "image/png" },
  });
});

const erasure = (seq: number, at: number) => ({
  seq,
  kind: "values.erased",
  data: { values: [{ seq: at, path: "/payload" }] } as never,
});

test("`fillEvents` leaves empty and lists absent a value a `values.erased` record covers, as `{ seq; kind; path; blob }`, whatever the store holds [reading.absent]", async () => {
  const blobs = mapBlobs();
  const [spilled] = await spillEvents(blobs, runId, [signal("kept")], {
    over: 0,
  });
  const stored = { ...spilled!, seq: 1 };
  const filled = await fillEvents(blobs, runId, [stored, erasure(2, 1)]);
  expect(blobs.held.size).toBe(1);
  expect(filled.events[0]).toEqual(stored);
  const blob = stored.blobs![0]!.blob;
  expect(filled.absent).toEqual([
    { seq: 1, kind: "input.signal", path: "/payload", blob },
  ]);
});

test("a read through `filledLog` that stops before the run's head reads the rest of the log for records: a value a later record covers reads empty, whatever the store holds [reading.record-follows]", async () => {
  const blobs = mapBlobs();
  const [spilled] = await spillEvents(blobs, runId, [signal("kept")], {
    over: 0,
  });
  const log = [{ ...spilled!, seq: 1 }, erasure(2, 1)];
  const reader = (events: typeof log) =>
    filledLog(
      {
        head: () => Promise.resolve(events.length),
        read: ({ fromSeq = 1, limit = events.length }) =>
          Promise.resolve(
            events.filter((e) => e.seq >= fromSeq).slice(0, limit),
          ),
      } as unknown as LogStore,
      blobs,
    );
  const first = { runId, limit: 1 } as never;
  const [before] = await reader(log.slice(0, 1)).read(first);
  expect(before?.data).toMatchObject({ payload: "kept" });
  const [after] = await reader(log).read(first);
  expect(after?.data).toMatchObject({ payload: "" });
});
