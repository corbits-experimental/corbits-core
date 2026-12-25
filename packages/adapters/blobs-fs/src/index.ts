import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ifExists, writeAtomic } from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  BlobName,
  deleting,
  RunClosedError,
  SALT_BYTES,
  storedSpan,
  writeBlob,
  type Blobs,
  type ByteStream,
  type Deleting,
  type PutBlobRequest,
  type PutBlobResult,
} from "@corbits-experimental/core-protocol";

export interface BlobsFsOptions {
  dir: string;
}

// The content size of the blob stored at `path`, or undefined.
async function sizeAt(path: string): Promise<number | undefined> {
  const stats = await ifExists(stat(path));
  return stats === undefined ? undefined : stats.size - SALT_BYTES;
}

// What a delete asks of a run's folder `dir`.
async function removeFrom(dir: string, asked: Deleting): Promise<void> {
  if ("all" in asked) {
    await rm(dir, { recursive: true, force: true });
    return;
  }
  // A put still streaming is a `.put-` file, no blob yet: kept.
  const ids =
    "only" in asked
      ? asked.only
      : ((await ifExists(readdir(dir))) ?? []).filter(
          (name) => BlobName.allows(name) && !asked.except.has(name),
        );
  await Promise.all(ids.map((id) => rm(join(dir, id), { force: true })));
}

// Whether `<dir>/<runId>/blobs.closed` is there: a run closed for good.
const isClosed = async (marker: string): Promise<boolean> =>
  (await ifExists(stat(marker))) !== undefined;

async function writePartial(
  path: string,
  req: PutBlobRequest,
  signal?: AbortSignal,
): Promise<PutBlobResult> {
  const file = await open(path, "wx");
  try {
    const write = async (chunk: Uint8Array): Promise<void> => {
      await file.write(chunk);
    };
    const put = await writeBlob(req, write, signal);
    await file.sync();
    return put;
  } finally {
    await file.close();
  }
}

// The put's bytes to a file of its own, renamed to the blob's name once
// whole; nothing is left when they fail.
async function store(
  folder: string,
  req: PutBlobRequest,
  signal?: AbortSignal,
): Promise<PutBlobResult> {
  await mkdir(folder, { recursive: true });
  const partial = join(folder, `.put-${crypto.randomUUID()}`);
  try {
    const put = await writePartial(partial, req, signal);
    await rename(partial, join(folder, put.blob));
    return put;
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

// Checked, written, then checked again: a close writes its marker before
// it removes the folder, so a put the removal did not see finds the marker
// and takes its blob back, and one whose file the removal took fails its
// rename and finds it too.
async function closedPut(
  folder: string,
  marker: string,
  req: PutBlobRequest,
  signal?: AbortSignal,
): Promise<PutBlobResult> {
  if (await isClosed(marker)) throw new RunClosedError(req.runId);
  let put: PutBlobResult;
  try {
    put = await store(folder, req, signal);
  } catch (error) {
    if (await isClosed(marker)) throw new RunClosedError(req.runId);
    throw error;
  }
  if (!(await isClosed(marker))) return put;
  await rm(join(folder, put.blob), { force: true });
  throw new RunClosedError(req.runId);
}

// `<dir>/<runId>/blobs/`, one file per blob under its name. Run ids and
// blob names are safe file names as they stand. The
// fs log, lease and inbox keep their files in `<dir>/<runId>` when given the
// same `dir`, so deleting a run's blobs removes only this folder: erasing
// content keeps the log. A put streams to a file of its own and is renamed
// to its name once whole, so a reader sees a blob whole or not at all, and
// a get streams the part it asks for. A closed run's marker,
// `<dir>/<runId>/blobs.closed`, outlives the folder.
export function createBlobsFs(options: BlobsFsOptions): Blobs {
  const run = (runId: string): string => join(options.dir, runId, "blobs");
  const marker = (runId: string): string =>
    join(options.dir, runId, "blobs.closed");
  return {
    put: (req, signal) =>
      abortable(signal, () =>
        closedPut(run(req.runId), marker(req.runId), req, signal),
      ),
    get: (req, signal) =>
      abortable(signal, async () => {
        const path = join(run(req.runId), req.blob);
        const size = await sizeAt(path);
        if (size === undefined) return;
        const { start, end } = storedSpan(size, req);
        if (end === start) return { size, bytes: new Blob([]).stream() };
        const read = createReadStream(path, { start, end: end - 1 });
        return { size, bytes: Readable.toWeb(read) as ByteStream };
      }),
    stat: ({ runId, ids }, signal) =>
      abortable(signal, () =>
        Promise.all(ids.map((id) => sizeAt(join(run(runId), id)))),
      ),
    delete: (req, signal) =>
      abortable(signal, () => removeFrom(run(req.runId), deleting(req))),
    close: ({ runId }, signal) =>
      abortable(signal, async () => {
        await mkdir(join(options.dir, runId), { recursive: true });
        await writeAtomic(marker(runId), "");
        await rm(run(runId), { recursive: true, force: true });
      }),
  };
}
