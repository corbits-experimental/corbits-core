import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byteStream } from "@corbits-experimental/core-protocol";
import {
  blobsCases,
  blobsNodeCases,
  blobsSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createBlobsFs } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "blobs-fs-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let dirs = 0;
const freshDir = (): string => {
  dirs += 1;
  return join(root, String(dirs));
};

conformance(
  "blobs-fs [adapter.blobs.passes][adapter.blobs.write-blob]",
  () => {
    const dir = freshDir();
    return Promise.resolve({
      port: createBlobsFs({ dir }),
      another: () => Promise.resolve(createBlobsFs({ dir })),
    });
  },
  [...blobsCases, ...blobsNodeCases, ...blobsSharedCases],
);

test("blobs-fs keeps a blob at `<dir>/<runId>/blobs/<blob>`, and a put that fails leaves nothing there [adapter.blobs.fs.path][adapter.blobs.fs.put-whole]", async () => {
  const dir = freshDir();
  const blobs = createBlobsFs({ dir });
  const bytes = byteStream(Uint8Array.of(7));
  const { blob } = await blobs.put({ runId: "run", size: 1, bytes });
  const short = { runId: "run", size: 2, bytes: byteStream(Uint8Array.of(7)) };
  await expect(blobs.put(short)).rejects.toThrow("stated 2 bytes");
  expect(await readdir(join(dir, "run", "blobs"))).toEqual([blob]);
});

test("on a `dir` shared with the fs log, lease and inbox, a delete of blobs-fs removes only the run's `blobs/` [adapter.blobs.fs.delete-only-blobs]", async () => {
  const dir = freshDir();
  const blobs = createBlobsFs({ dir });
  const bytes = byteStream(Uint8Array.of(7));
  await blobs.put({ runId: "run", size: 1, bytes });
  await writeFile(join(dir, "run", "log.jsonl"), "");
  await writeFile(join(dir, "run", "lease.json"), "{}");
  await blobs.delete({ runId: "run" });
  expect((await readdir(join(dir, "run"))).toSorted()).toEqual([
    "lease.json",
    "log.jsonl",
  ]);
});
