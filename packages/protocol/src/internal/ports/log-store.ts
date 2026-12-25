import { parse, type Parsed, lazy } from "../shapes/parse.ts";
import { type } from "arktype";
import { storedForm } from "../events/positions.ts";
import type { DeleteRunRequest } from "./blobs.ts";
import { NewEvent, parseNewEvent, type Event } from "../events/schema.ts";
import { RunId, LeaseNumber } from "../shapes/ids.ts";
import { Labels, objectOnly, safeInteger } from "../shapes/misc.ts";

// A store answers the first three; `ChainBroken` comes from a node's door,
// `withIntegrity`; `TooLarge`, with the index of the
// event, and `RunErased`, for a run erased whole (§3.7), from the node's
// `withSpill`.
export type AppendError =
  | "LeaseLost"
  | "SequenceConflict"
  | "DuplicateEvent"
  | "ChainBroken"
  | "TooLarge"
  | "RunErased";

const APPEND = {
  runId: RunId,
  "expectedSeq?": safeInteger(0),
  lease: LeaseNumber,
} as const;

// An append with no events is the fencing append: it
// registers `lease` as current and returns the head, so it needs no
// `expectedSeq`.
export const AppendRequest = lazy(() =>
  type({ ...APPEND, events: NewEvent.array() }),
);
export type AppendRequest = typeof AppendRequest.infer;

// The request around its events, each of which is checked by its own kind.
const AppendHead = type({ ...APPEND, events: "unknown[]" });

// Everything a store checks before it looks at the log:
// the request's shape, each event against `NewEvent` (its format first, then
// the variant its kind names), each event naming the run appended to and in
// its stored form (§3.7), and an `expectedSeq` on any append that writes.
// Its size is the node's to judge, once it has spilled (`withSpill`).
export function parseAppendRequest(value: unknown): Parsed<AppendRequest> {
  const head = parse(AppendHead, value);
  if (!head.ok) return head;
  const { runId, expectedSeq, events } = head.value;
  const issues = events.flatMap((event, i) => {
    const at = `events[${String(i)}]`;
    const parsed = parseNewEvent(event);
    if (!parsed.ok) return parsed.issues.map((issue) => `${at}: ${issue}`);
    if (parsed.value.runId !== runId) {
      return [`${at} names run ${parsed.value.runId}, not ${runId}`];
    }
    const problem = storedForm(parsed.value);
    return problem === undefined ? [] : [`${at}: ${problem}`];
  });
  if (events.length > 0 && expectedSeq === undefined) {
    issues.push("an append with events must name expectedSeq");
  }
  return issues.length === 0
    ? { ok: true, value: head.value as AppendRequest }
    : { ok: false, issues };
}

// `owed`: the events are stored, and a node behind the store could not do
// the duties they create; the appender leaves the run
// unfinished so the duties are done again.
export type AppendResult =
  | { ok: true; head: number; owed?: true }
  | { ok: false; error: Exclude<AppendError, "TooLarge"> }
  | { ok: false; error: "TooLarge"; index: number };

// `maxBytes`: the answer's events sum to at most that many bytes of JCS, but
// for one event larger than it, which is answered alone (`withinBytes`).
export const ReadRequest = type({
  runId: RunId,
  "fromSeq?": safeInteger(1),
  "limit?": safeInteger(0),
  "maxBytes?": safeInteger(1),
});
export type ReadRequest = typeof ReadRequest.infer;

export const HeadRequest = type({ runId: RunId });
export type HeadRequest = typeof HeadRequest.infer;

// Runs are listed by their last append, least recent first, or most recent
// first with `newest`. Every non-empty page carries a `cursor` that resumes
// after its last run, so a reader that keeps asking with it sees every run
// that changed since, once each, as it is now. `live` lists
// only the runs whose log holds no terminal event; `labels` only those whose
// `run.started` carries every pair given.
export const ListRunsRequest = objectOnly(
  type({
    "cursor?": "string",
    "limit?": safeInteger(1),
    "live?": "boolean",
    "newest?": "boolean",
    "labels?": Labels,
  }),
);
export type ListRunsRequest = typeof ListRunsRequest.infer;

export interface ListRunsResult {
  runIds: RunId[];
  cursor?: string;
}

export interface LogStore {
  append(req: AppendRequest, signal?: AbortSignal): Promise<AppendResult>;
  read(req: ReadRequest, signal?: AbortSignal): Promise<Event[]>;
  // 0 for a run the store has never seen.
  head(req: HeadRequest, signal?: AbortSignal): Promise<number>;
  listRuns(req: ListRunsRequest, signal?: AbortSignal): Promise<ListRunsResult>;
  // The run's whole log: afterwards its head is 0 and no
  // listing names it. No event is ever deleted on its own.
  delete(req: DeleteRunRequest, signal?: AbortSignal): Promise<void>;
}

// What a log store knows of a run when it answers an append: the seq of
// each of the request's event ids already in the log, the head, and the
// greatest lease it has accepted.
export interface AppendState {
  placed: ReadonlyMap<string, number>;
  head: number;
  current: number | undefined;
}

// An answer to give as it stands, or "write": write the request's events
// (none for a fencing append) and make its lease current.
export type AppendVerdict = AppendResult | "write";

// The append precedence (rule port.log.append) over what the store read of the run, for a
// request that passed `parseAppendRequest`. Every store answers the same
// way because each asks this.
export function appendVerdict(
  state: AppendState,
  req: AppendRequest,
): AppendVerdict {
  const { placed, head, current } = state;
  // Only an append with events reads it, and parseAppendRequest made every
  // such append name it.
  const { expectedSeq = 0, lease, events } = req;
  const retry =
    events.length > 0 &&
    events.every((e, i) => placed.get(e.id) === expectedSeq + i + 1);
  if (retry) return { ok: true, head };
  if (current !== undefined && lease < current) {
    return { ok: false, error: "LeaseLost" };
  }
  if (events.length === 0) return "write";
  if (expectedSeq !== head) return { ok: false, error: "SequenceConflict" };
  const ids = new Set(events.map((e) => e.id));
  if (ids.size !== events.length || events.some((e) => placed.has(e.id))) {
    return { ok: false, error: "DuplicateEvent" };
  }
  return "write";
}

// A store as a reader sees it, which nothing appends through.
export type LogReader = Pick<LogStore, "read" | "head" | "listRuns">;
