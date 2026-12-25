import { abortable } from "../ports/abort.ts";
import { randomBytes } from "../ambient.ts";
import type { RunId } from "../shapes/ids.ts";
import type {
  BlobBody,
  Blobs,
  ByteRange,
  ByteStream,
  GetBlobRequest,
  PutBlobRequest,
  PutBlobResult,
} from "../ports/blobs.ts";
import { RunClosedError } from "../ports/run-closed.ts";
import { Sha256 } from "./sha256.ts";
import { deleting, type Deleting } from "../ports/deleting.ts";

// A blob as a store holds it: 16 random bytes, then the
// content. Its name hashes both, so a name says nothing of its content once
// the blob is gone, however short or guessable the content was.
export const SALT_BYTES = 16;

// The most content one blob may hold unless its node is told otherwise
// (`maxBlobBytes`).
export const MAX_BLOB_BYTES = 64 * 1024 * 1024;

// A blob's name: what its stored bytes hash to.
export function blobName(stored: Uint8Array): string {
  return `sha256-${new Sha256().update(stored).hex()}`;
}

// A put whose bytes were not the size it stated: nothing of it is kept.
export class BlobSizeError extends Error {
  constructor(size: number, got: number) {
    const more = got > size ? "more than" : String(got);
    super(`a blob put stated ${String(size)} bytes and sent ${more}`);
    this.name = "BlobSizeError";
  }
}

// What a store does with a put: `sink` takes the stored
// bytes in order, the salt first, while they are hashed and counted, and
// the name and content size come back once the bytes ended, exactly `size`
// of them when it was stated. A store commits what its sink took only then:
// on a throw, the bytes' own error among them, it keeps nothing.
export async function writeBlob(
  req: PutBlobRequest,
  sink: (chunk: Uint8Array) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<PutBlobResult> {
  const hash = new Sha256();
  // A copy as stored brings its own salt among its bytes.
  const salted = req.stored === true ? SALT_BYTES : 0;
  const expected = req.size === undefined ? undefined : req.size + salted;
  if (req.stored !== true) {
    const salt = randomBytes(SALT_BYTES);
    hash.update(salt);
    await sink(salt);
  }
  let got = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      got += chunk.length;
      if (expected !== undefined && got > expected) {
        throw new BlobSizeError(expected, got);
      }
      hash.update(chunk);
      controller.enqueue(chunk);
    },
  });
  const into = new WritableStream<Uint8Array>({
    write: (chunk) => sink(chunk),
  });
  await req.bytes.pipeThrough(counted).pipeTo(into, signal ? { signal } : {});
  if (expected !== undefined && got !== expected) {
    throw new BlobSizeError(expected, got);
  }
  if (got < salted) throw new BlobSizeError(salted, got);
  return { blob: `sha256-${hash.hex()}`, size: got - salted };
}

// The part of `size` bytes of content a range asks for: clamped to the
// content, so a range past its end answers no bytes (`blobs/ranges.jsonl`).
export function servedRange(size: number, range?: ByteRange): ByteRange {
  if (range === undefined) return { offset: 0, length: size };
  const offset = Math.min(range.offset, size);
  return { offset, length: Math.min(range.length, size - offset) };
}

// Where in the stored bytes a get's answer lies: past the salt, unless it
// asks for the stored form.
export function storedSpan(
  size: number,
  req: Pick<GetBlobRequest, "range" | "stored">,
): { start: number; end: number } {
  if (req.stored === true) return { start: 0, end: SALT_BYTES + size };
  const { offset, length } = servedRange(size, req.range);
  const start = SALT_BYTES + offset;
  return { start, end: start + length };
}

// `bytes` as a stream of one piece.
export function byteStream(bytes: Uint8Array): ByteStream {
  return new ReadableStream({
    start: (controller) => {
      if (bytes.length > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}

// Pieces of bytes as one buffer.
export function joinBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

// All of a stream's bytes, for a reader that wants them whole.
export async function readAll(stream: ByteStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// A get's answer from a store that holds the stored bytes whole.
export function bodyOf(stored: Uint8Array, req: GetBlobRequest): BlobBody {
  const size = stored.length - SALT_BYTES;
  const { start, end } = storedSpan(size, req);
  return { size, bytes: byteStream(stored.slice(start, end)) };
}

function remove(
  held: Map<string, unknown>,
  asked: Exclude<Deleting, { all: true }>,
): void {
  const ids =
    "only" in asked
      ? asked.only
      : [...held.keys()].filter((id) => !asked.except.has(id));
  for (const id of ids) held.delete(id);
}

// Each run's blobs in a map of its own: what a node with no blob store
// given keeps its runs' bytes in, so media works with no configuration
//. Gone when the process stops. A put checks the closed runs as it begins
// and again as it commits, which no close can come between.
export function createBlobsMemory(): Blobs {
  const runs = new Map<RunId, Map<string, Uint8Array>>();
  const closed = new Set<RunId>();
  const open = (runId: RunId): void => {
    if (closed.has(runId)) throw new RunClosedError(runId);
  };
  return {
    put: (req, signal) =>
      abortable(signal, async () => {
        open(req.runId);
        const chunks: Uint8Array[] = [];
        const put = await writeBlob(req, (c) => void chunks.push(c), signal);
        open(req.runId);
        const held = runs.get(req.runId) ?? new Map<string, Uint8Array>();
        if (!held.has(put.blob)) held.set(put.blob, joinBytes(chunks));
        runs.set(req.runId, held);
        return put;
      }),
    get: (req, signal) =>
      abortable(signal, () => {
        const stored = runs.get(req.runId)?.get(req.blob);
        return stored && bodyOf(stored, req);
      }),
    stat: ({ runId, ids }, signal) =>
      abortable(signal, () =>
        ids.map((id) => {
          const stored = runs.get(runId)?.get(id);
          return stored && stored.length - SALT_BYTES;
        }),
      ),
    delete: (req, signal) =>
      abortable(signal, () => {
        const asked = deleting(req);
        const held = runs.get(req.runId);
        if ("all" in asked) runs.delete(req.runId);
        else if (held !== undefined) remove(held, asked);
      }),
    close: ({ runId }, signal) =>
      abortable(signal, () => {
        closed.add(runId);
        runs.delete(runId);
      }),
  };
}
