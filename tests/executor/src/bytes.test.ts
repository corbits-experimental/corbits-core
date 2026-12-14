// The bytes a run's port calls read through the reference executor
//: what reaches the blob store shows what the executor kept.

import { expect, test } from "bun:test";
import {
  byteStream,
  createBlobsMemory,
  readAll,
  type BlobDescriptor,
  type Blobs,
  type ByteRange,
  type Director,
} from "@corbits-experimental/core-protocol";
import {
  listTools,
  nodeStart,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores, setup } from "./harness.ts";

const MIB = 1024 * 1024;

// Blob `letter`, of `size` bytes of content.
const blob = (letter: string, size: number): BlobDescriptor => ({
  blob: `sha256-${letter.repeat(64)}`,
  mediaType: "application/octet-stream",
  size,
});

interface Open {
  readonly descriptor: BlobDescriptor;
  readonly range?: ByteRange;
}

// A director whose run makes one call for each of `count` reads, in turn.
const reads = (count: number): Director => ({
  ref: "test/bytes",
  hash: "bytes-1",
  decide: (_state, cause) => {
    const done =
      cause.type === "outcome"
        ? Number(cause.intent.data.intentId.slice(1)) + 1
        : 0;
    return done === count
      ? [{ type: "complete" }]
      : [listTools(`i${String(done)}`)];
  },
});

// One executor whose run's call `i` reads `opens[i]` whole from a store
// that holds each of `held` for every run. `gets` is each get the store
// was asked: the run, the blob's letter, and the range if one was asked.
async function reading(
  opens: readonly Open[],
  held: readonly BlobDescriptor[],
) {
  const gets: string[] = [];
  const read: number[] = [];
  const content = new Uint8Array(Math.max(0, ...held.map((d) => d.size)));
  const blobs: Blobs = {
    ...createBlobsMemory(),
    // eslint-disable-next-line require-await -- a store answers a promise
    get: async ({ runId, blob: name, range }) => {
      const at = range
        ? ` ${String(range.offset)}+${String(range.length)}`
        : "";
      gets.push(`${runId} ${name.slice(7, 8)}${at}`);
      const size = held.find((d) => d.blob === name)?.size;
      if (size === undefined) return;
      const { offset, length } = range ?? { offset: 0, length: size };
      const bytes = byteStream(content.subarray(offset, offset + length));
      return { size, bytes };
    },
  };
  const stores: Stores & { blobs: Blobs } = { ...memoryStores(), blobs };
  const director = reads(opens.length);
  const made = await setup(
    {
      "tools.list": async (_input, signal, context) => {
        const { descriptor, range } = opens[Number(context.intentId.slice(1))]!;
        const stream = await context.bytes.open(descriptor, range, signal);
        read.push((await readAll(stream)).length);
        return { ok: true, output: { tools: [] } };
      },
    },
    director,
    { stores },
  );
  const again = async (runId: string) => {
    await nodeStart(stores, director.ref, runId);
    return made.executor.run(runId);
  };
  return { ...made, gets, read, again };
}

test("a whole blob of at most 4 MiB that a call read is kept by the executor: read again, by this call or a later one, it is not fetched from the store [executor.bytes.kept]", async () => {
  const small = blob("a", 3);
  const edge = blob("b", 4 * MIB);
  const opens = [small, edge, small, edge].map((descriptor) => ({
    descriptor,
  }));
  const { runId, start, gets, read } = await reading(opens, [small, edge]);
  expect((await start()).status).toBe("done");
  expect(read).toEqual([3, 4 * MIB, 3, 4 * MIB]);
  expect(gets).toEqual([`${runId} a`, `${runId} b`]);
});

test("the blobs the executor keeps are at most 32 MiB in all: one more lets go the least recently read, which is fetched again when next read [executor.bytes.kept]", async () => {
  const eight = "abcdef01".split("").map((letter) => blob(letter, 4 * MIB));
  const ninth = blob("2", 4 * MIB);
  const [first, second] = eight as [BlobDescriptor, BlobDescriptor];
  // Eight fill it; the first is read again, so the ninth pushes out the second.
  const order = [...eight, first, ninth, first, second];
  const opens = order.map((descriptor) => ({ descriptor }));
  const { runId, start, gets } = await reading(opens, [...eight, ninth]);
  expect((await start()).status).toBe("done");
  expect(gets).toEqual(
    [..."abcdef01", "2", "b"].map((letter) => `${runId} ${letter}`),
  );
});

test("a kept blob is kept by run and name: another run of the same executor reading a blob of the same name fetches it from its own store [executor.bytes.kept]", async () => {
  const small = blob("a", 3);
  const opens = [{ descriptor: small }, { descriptor: small }];
  const { runId, start, again, gets } = await reading(opens, [small]);
  expect((await start()).status).toBe("done");
  expect((await again("bytes-other-run")).status).toBe("done");
  expect(gets).toEqual([`${runId} a`, "bytes-other-run a"]);
});

test("a ranged read, and any read of a blob larger than 4 MiB, is read from the store each time and never kept [executor.bytes.streams]", async () => {
  const small = blob("a", 10);
  const large = blob("c", 4 * MIB + 1);
  const part = { descriptor: small, range: { offset: 2, length: 5 } };
  const opens = [part, part, { descriptor: large }, { descriptor: large }];
  const { runId, start, gets, read } = await reading(opens, [small, large]);
  expect((await start()).status).toBe("done");
  expect(read).toEqual([5, 5, 4 * MIB + 1, 4 * MIB + 1]);
  expect(gets).toEqual([
    `${runId} a 2+5`,
    `${runId} a 2+5`,
    `${runId} c`,
    `${runId} c`,
  ]);
});
