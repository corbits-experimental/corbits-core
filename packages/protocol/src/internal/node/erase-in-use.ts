import { listingBytes } from "../blobs/bytes.ts";
import { heldValues } from "../blobs/held.ts";
import { named } from "./erasure-record.ts";
import type { Event, NewInput } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import { refuse, type Failure } from "../shapes/misc.ts";
import type { ValuePosition } from "../shapes/value-ref.ts";

// What else reads the bytes an erasure of values takes:
// every position listing them, and the inputs queued for the run.

// The bytes each of `values` lists: the blobs its event names with a
// `mediaType` at that position, which go with the value.
export function bytesOf(
  events: readonly Event[],
  values: readonly ValuePosition[],
): string[] {
  const ids = values.flatMap((ref) =>
    (events[ref.seq - 1]?.blobs ?? [])
      .filter(
        (entry) => entry.mediaType !== undefined && entry.path === ref.path,
      )
      .map((entry) => entry.blob),
  );
  return [...new Set(ids)];
}

// Every position of `events` that lists one of `blobs` as bytes: where else
// the bytes an erasure takes are read from.
function listing(
  events: readonly Event[],
  blobs: readonly string[],
): ValuePosition[] {
  const wanted = new Set(blobs);
  const seen = new Set<string>();
  return events.flatMap((event) =>
    (event.blobs ?? []).flatMap(({ path, blob, mediaType }) => {
      const key = `${String(event.seq)} ${path}`;
      if (mediaType === undefined || !wanted.has(blob) || seen.has(key)) {
        return [];
      }
      seen.add(key);
      return [{ seq: event.seq, path }];
    }),
  );
}

// How many of a run's queued inputs a node reads for the bytes they name:
// a run at rest has few queued, if any.
export const QUEUED_READ = 1_000;

// The first of `blobs` an input queued for the run names, which its
// executor will append and must find held. A pull removes nothing
//, so the node reads the queue to know.
function queuedNaming(
  queued: readonly NewInput[],
  blobs: readonly string[],
): string | undefined {
  const wanted = new Set(blobs);
  for (const input of queued) {
    const entries = listingBytes(input).blobs ?? [];
    const hit = entries.find((e) => e.mediaType && wanted.has(e.blob));
    if (hit !== undefined) return hit.blob;
  }
  return undefined;
}

// Why a run that has not ended may not lose `values` and `bytes` (the
// bytes named and those `values` list) for what its state holds, or
// undefined: its state holds one of `values` or a position listing those
// bytes. Bytes are one blob wherever they are listed, so taking them from
// one position takes them from every other, and the run's next append
// restating them would be refused `blob-not-held`.
export function heldInUse(
  runId: RunId,
  events: readonly Event[],
  values: readonly ValuePosition[],
  bytes: readonly string[],
): { ok: false; error: Failure } | undefined {
  const asked = new Set(values.map((ref) => named(ref)));
  const others = listing(events, bytes).filter((ref) => !asked.has(named(ref)));
  const held = heldValues(events, [...values, ...others]);
  if (held.length === 0) return undefined;
  const what = held
    .map((ref) =>
      asked.has(named(ref))
        ? named(ref)
        : `${named(ref)} (listing bytes erased with it)`,
    )
    .join(", ");
  return refuse(
    "value-in-use",
    `run ${runId} has not ended and its state holds ${what}: a turn is held until a turn.compacted covers it, an intent's input until its outcome, a gate's request until the gate clears, and the trigger and a workflow's or a module's values until the run ends`,
  );
}

// Why such a run may not lose `bytes` for an input queued for it
// (`queued`, the first `QUEUED_READ` the node pulled), or undefined.
export function queuedInUse(
  runId: RunId,
  queued: readonly NewInput[],
  bytes: readonly string[],
): { ok: false; error: Failure } | undefined {
  const hit = queuedNaming(queued, bytes);
  if (hit === undefined) return undefined;
  return refuse(
    "value-in-use",
    `run ${runId} has not ended and an input queued for it names blob ${hit}, bytes the erasure takes: erase once the run has taken the input`,
  );
}
