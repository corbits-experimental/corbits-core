import {
  byteStream,
  bytesReader,
  hasBytes,
  putInto,
  readAll,
  withBytes,
  type Blobs,
  type BytesReader,
  type RunId,
} from "@corbits-experimental/core-protocol";

// Whole blobs this executor read lately, by run and name, up to
// `CACHE_BYTES` in all. A model adapter sends a turn's image again with
// every later turn, and would read it from the node each time. A name
// hashes its blob's bytes, so what is kept under it never goes stale; only
// a blob of at most `ITEM_BYTES` is kept, and the least lately read goes
// first.
const CACHE_BYTES = 32 * 1024 * 1024;
const ITEM_BYTES = 4 * 1024 * 1024;

export class BytesCache {
  private readonly held = new Map<string, Uint8Array>();
  private total = 0;

  get(key: string): Uint8Array | undefined {
    const bytes = this.held.get(key);
    if (bytes === undefined) return undefined;
    this.held.delete(key);
    this.held.set(key, bytes);
    return bytes;
  }

  set(key: string, bytes: Uint8Array): void {
    if (bytes.length > ITEM_BYTES || this.held.has(key)) return;
    this.held.set(key, bytes);
    this.total += bytes.length;
    for (const [oldest, kept] of this.held) {
      if (this.total <= CACHE_BYTES) break;
      this.held.delete(oldest);
      this.total -= kept.length;
    }
  }
}

// Run `runId`'s bytes as its ports read them: a whole read of a small blob
// through `cache`, any other straight from the store.
export function cachedReader(
  blobs: Pick<Blobs, "get"> | undefined,
  runId: RunId,
  cache: BytesCache,
): BytesReader {
  const store = bytesReader(blobs, runId);
  return {
    open: async (descriptor, range, signal) => {
      if (range !== undefined || descriptor.size > ITEM_BYTES) {
        return store.open(descriptor, range, signal);
      }
      const key = `${runId} ${descriptor.blob}`;
      const kept = cache.get(key);
      if (kept !== undefined) return byteStream(kept.slice());
      const bytes = await readAll(
        await store.open(descriptor, undefined, signal),
      );
      cache.set(key, bytes);
      return byteStream(bytes.slice());
    },
  };
}

// A port's output with the bytes it hands over put into run `runId`'s
// blobs, each named by its descriptor; undefined when
// it hands bytes over and the executor has no blob store to put them in.
export async function putOutput(
  blobs: Pick<Blobs, "put"> | undefined,
  runId: RunId,
  output: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  if (!hasBytes(output)) return output;
  if (blobs === undefined) return undefined;
  return await withBytes(output, putInto(blobs, runId), signal);
}
