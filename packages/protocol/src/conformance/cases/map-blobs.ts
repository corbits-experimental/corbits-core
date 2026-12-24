import { joinBytes, writeBlob, type Blobs } from "../../index.ts";
import { bodyOf, SALT_BYTES } from "../../internal/blobs/stored.ts";

// A blob store in a map, so a case can hold a run's blobs back and then
// put them.
// `held` maps each name to the bytes stored under it, whatever the run.
export function mapBlobs(
  held = new Map<string, Uint8Array>(),
): Blobs & { readonly held: Map<string, Uint8Array> } {
  const clear = (): Promise<void> => Promise.resolve(held.clear());
  return {
    held,
    put: async (req) => {
      const chunks: Uint8Array[] = [];
      const put = await writeBlob(req, (chunk) => void chunks.push(chunk));
      held.set(put.blob, joinBytes(chunks));
      return put;
    },
    get: (req) => {
      const stored = held.get(req.blob);
      return Promise.resolve(stored && bodyOf(stored, req));
    },
    stat: ({ ids }) =>
      Promise.resolve(
        ids.map((id) => {
          const stored = held.get(id);
          return stored && stored.length - SALT_BYTES;
        }),
      ),
    delete: clear,
    close: clear,
  };
}
