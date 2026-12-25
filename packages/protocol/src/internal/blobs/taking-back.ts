import type { RunId } from "../shapes/ids.ts";
import type { Blobs } from "../ports/blobs.ts";

// `blobs`, and a way to take back what was put through them: a refused
// append is an everyday product of a sequence conflict or a lost lease, and
// its retry spills anew under new names.
export function takingBack(
  blobs: Blobs,
  runId: RunId,
): { blobs: Blobs; unput: (signal?: AbortSignal) => Promise<void> } {
  // One place for each put, in the order asked, filled once it is answered.
  const puts: { blob?: string }[] = [];
  const put: Blobs["put"] = async (req, signal) => {
    const place: { blob?: string } = {};
    puts.push(place);
    const answer = await blobs.put(req, signal);
    place.blob = answer.blob;
    return answer;
  };
  return {
    blobs: {
      put,
      get: (req, signal) => blobs.get(req, signal),
      stat: (req, signal) => blobs.stat(req, signal),
      delete: (req, signal) => blobs.delete(req, signal),
      close: (req, signal) => blobs.close(req, signal),
    },
    unput: async (signal) => {
      const ids = puts.flatMap(({ blob }) =>
        blob === undefined ? [] : [blob],
      );
      if (ids.length > 0) await blobs.delete({ runId, ids }, signal);
    },
  };
}
