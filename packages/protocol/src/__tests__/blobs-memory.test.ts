// The blob store a node keeps when given none.

import { expect, test } from "bun:test";
import { conformance } from "../conformance/bun.ts";
import { blobsCases, blobsNodeCases } from "../conformance/index.ts";
import { byteStream, createBlobsMemory, readAll } from "../index.ts";

conformance(
  "blobs-memory",
  () => Promise.resolve({ port: createBlobsMemory() }),
  [...blobsCases, ...blobsNodeCases],
);

test("createBlobsMemory copies bytes in and out: bytes changed after put or get change nothing held [adapter.blobs.memory.copies]", async () => {
  const blobs = createBlobsMemory();
  const runId = "run";
  const bytes = Uint8Array.of(1, 2, 3);
  const { blob } = await blobs.put({
    runId,
    size: 3,
    bytes: byteStream(bytes),
  });
  bytes[0] = 9;
  const first = await readAll((await blobs.get({ runId, blob }))!.bytes);
  first.set([8], 0);
  const again = await readAll((await blobs.get({ runId, blob }))!.bytes);
  expect(again).toEqual(Uint8Array.of(1, 2, 3));
});
