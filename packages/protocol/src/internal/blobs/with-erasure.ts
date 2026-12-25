import type { Event } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import type { Blobs } from "../ports/blobs.ts";
import type { LogStore } from "../ports/log-store.ts";
import { erasedBy, valueKey } from "./erased.ts";
import { valueEntries } from "../events/positions.ts";

// What a run's records cover of its blobs, folded as its log grows: each
// spilled value's blob, where, and the records read so far.
interface Folded {
  head: number;
  readonly entries: { seq: number; path: string; blob: string }[];
  through: number;
  readonly named: Set<string>;
  readonly blobs: Set<string>;
}

// How many runs' folds are kept; past it the least recently read is
// dropped and folded again from its first event when next read.
const CAP = 10_000;

// A value at `path` of event `seq` is covered by a record naming it or a
// value that holds it.
function covers(folded: Folded, seq: number, path: string): boolean {
  if (folded.named.has(valueKey(seq, path))) return true;
  const cut = path.lastIndexOf("/");
  return cut !== -1 && covers(folded, seq, path.slice(0, cut));
}

// Reads that overlap ask for the same events: those another folded while
// this one waited for its own are passed over.
function fold(folded: Folded, read: readonly Event[]): void {
  const events = read.filter(({ seq }) => seq > folded.head);
  for (const event of events) {
    for (const { path, blob } of valueEntries(event)) {
      folded.entries.push({ seq: event.seq, path, blob });
    }
    folded.head = event.seq;
  }
  const { through, named, blobs } = erasedBy(events);
  folded.through = Math.max(folded.through, through);
  for (const key of named) folded.named.add(key);
  for (const blob of blobs) folded.blobs.add(blob);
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
      named: new Set(),
      blobs: new Set(),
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
      ...folded.blobs,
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
