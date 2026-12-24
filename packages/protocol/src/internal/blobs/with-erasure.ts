import { valueEntries } from "../events/positions.ts";
import type { Event } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import type { Blobs } from "../ports/blobs.ts";
import type { LogStore } from "../ports/log-store.ts";
import { erasedBy } from "./spill.ts";

// What a run's records cover of its blobs, folded as its log grows: each
// spilled value's blob, where, and the records read so far.
interface Folded {
  head: number;
  readonly entries: { seq: number; path: string; blob: string }[];
  through: number;
  readonly named: Map<number, string[]>;
  readonly bytes: Set<string>;
}

// How many runs' folds are kept; past it the least recently read is
// dropped and folded again from its first event when next read.
const CAP = 10_000;

// A value at `path` of event `seq` is covered by a record naming it or a
// value that holds it.
function covers(folded: Folded, seq: number, path: string): boolean {
  return (folded.named.get(seq) ?? []).some(
    (named) => path === named || path.startsWith(`${named}/`),
  );
}

function fold(folded: Folded, events: readonly Event[]): void {
  for (const event of events) {
    for (const { path, blob } of valueEntries(event)) {
      folded.entries.push({ seq: event.seq, path, blob });
    }
    const { through, named, blobs } = erasedBy([event]);
    folded.through = Math.max(folded.through, through);
    for (const blob of blobs) folded.bytes.add(blob);
    for (const key of named) {
      const space = key.indexOf(" ");
      const seq = Number(key.slice(0, space));
      folded.named.set(seq, [
        ...(folded.named.get(seq) ?? []),
        key.slice(space + 1),
      ]);
    }
    folded.head = event.seq;
  }
}

// A node's blob store whose reads answer absent for every blob a record of
// its run covers, from the moment the record is appended and whatever the
// store still holds: an erasure records first and
// deletes after, and a byte read in between must not answer erased bytes.
// A spilled value's blob is covered by its position, bytes by the name the
// record gives them. Each read folds what the run's log gained since the
// last.
export function withErasure(blobs: Blobs, log: Pick<LogStore, "read">): Blobs {
  const kept = new Map<RunId, Folded>();
  const coveredOf = async (
    runId: RunId,
    signal?: AbortSignal,
  ): Promise<(blob: string) => boolean> => {
    const folded = kept.get(runId) ?? {
      head: 0,
      entries: [],
      through: 0,
      named: new Map(),
      bytes: new Set<string>(),
    };
    const fromSeq = folded.head + 1;
    fold(folded, await log.read({ runId, fromSeq }, signal));
    kept.delete(runId);
    kept.set(runId, folded);
    const [oldest] = kept.keys();
    if (kept.size > CAP && oldest !== undefined) kept.delete(oldest);
    // A run erased whole keeps no blob, those no event names included.
    if (folded.through > 0) return () => true;
    const gone = new Set([
      ...folded.bytes,
      ...folded.entries
        .filter(({ seq, path }) => covers(folded, seq, path))
        .map(({ blob }) => blob),
    ]);
    return (blob) => gone.has(blob);
  };
  return {
    ...blobs,
    get: async (req, signal) => {
      const covered = await coveredOf(req.runId, signal);
      return covered(req.blob) ? undefined : blobs.get(req, signal);
    },
    stat: async (req, signal) => {
      const covered = await coveredOf(req.runId, signal);
      const sizes = await blobs.stat(req, signal);
      return sizes.map((size, i) =>
        covered(req.ids[i] ?? "") ? undefined : size,
      );
    },
  };
}
