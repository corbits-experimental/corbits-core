// What every log store does the same way, whatever it keeps the log in
//.

import {
  parseAppendRequest,
  TERMINAL_KINDS,
  tooLarge,
  type AppendRequest,
  type Event,
  type ListRunsResult,
  type NewEvent,
  type RunId,
} from "@corbits-experimental/core-protocol";

// An append failing parseAppendRequest, or holding an event over the size
// an event may be as stored, is a programming error, not a domain answer:
// the node in front of the store spills and measures first. The call rejects and nothing is written (§2.2).
export function parsedAppend(req: AppendRequest): AppendRequest {
  const result = parseAppendRequest(req);
  if (!result.ok)
    throw new Error(`malformed append: ${result.issues.join("; ")}`);
  const large = result.value.events.flatMap((event, i) => {
    const problem = tooLarge(event);
    return problem === undefined ? [] : [`events[${String(i)}]: ${problem}`];
  });
  if (large.length > 0)
    throw new Error(`malformed append: ${large.join("; ")}`);
  return result.value;
}

// The events of an append as a store keeps them after `head`. `seq` is the
// store's; everything else, `v` and `at` too, is kept as given.
export function sequenced(events: readonly NewEvent[], head: number): Event[] {
  return events.map((event, i) => ({ ...event, seq: head + i + 1 }) as Event);
}

// The labels a run is listed by: those of the `run.started` that opens its
// log, when this append, after `head`, opens it.
export function startedLabels(
  events: readonly NewEvent[],
  head: number,
): Readonly<Record<string, string>> | undefined {
  const [first] = events;
  return head === 0 && first?.kind === "run.started"
    ? first.data.labels
    : undefined;
}

// Whether an append holds a terminal event, after which a `live` listing
// leaves its run out.
export const endsRun = (events: readonly NewEvent[]): boolean =>
  events.some((event) => TERMINAL_KINDS.has(event.kind));

// The events a read asks for: from `fromSeq` (1 at the least), at most
// `limit` of them.
export function eventsFrom<E>(
  events: readonly E[],
  fromSeq: number,
  limit: number,
): E[] {
  const start = Math.max(fromSeq, 1) - 1;
  return events.slice(start, start + limit);
}

// A page of a listing: its runs, and the cursor of the last one listed,
// which the next page starts after.
export function runsPage(
  runIds: RunId[],
  lastCursor: string | number | undefined,
): ListRunsResult {
  return lastCursor === undefined
    ? { runIds }
    : { runIds, cursor: String(lastCursor) };
}
