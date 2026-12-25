import type { RunId } from "../shapes/ids.ts";
import type { Blobs } from "../ports/blobs.ts";

// `blobs`, and a way to take back what was put through them: a refused
// append is an everyday product of a sequence conflict or a lost lease, and
// its retry spills anew under new names.
export function takingBack(
  blobs: Blobs,
  runId: RunId,
): { blobs: Blobs; unput: () => Promise<void> } {
  const ids: string[] = [];
  const put: Blobs["put"] = async (req, signal) => {
    const answer = await blobs.put(req, signal);
    ids.push(answer.blob);
    return answer;
  };
  return {
    blobs: { ...blobs, put },
    unput: () =>
      ids.length === 0 ? Promise.resolve() : blobs.delete({ runId, ids }),
  };
}
