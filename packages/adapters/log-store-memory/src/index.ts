import {
  endsRun,
  eventsFrom,
  parsedAppend,
  runsPage,
  sequenced,
  startedLabels,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  appendVerdict,
  hasLabels,
  type AppendRequest,
  type AppendResult,
  type Event,
  type ListRunsRequest,
  type ListRunsResult,
  type LogStore,
  type ReadRequest,
  type RunId,
  withinBytes,
} from "@corbits-experimental/core-protocol";

// Callers must not be able to rewrite history by mutating what they passed
// in or got back, so what is stored is frozen as it comes in, the caller's
// own objects included, and a read hands out the stored events themselves.
// A subtree already frozen (a turn every request repeats) is not walked
// again, so a log whose events repeat earlier ones costs little more than
// the new parts.
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) frozen(item);
    Object.freeze(value);
  }
  return value;
}

interface RunLog {
  readonly events: Event[];
  // Each event's seq by id, for the append rules.
  readonly seqs: Map<string, number>;
  // What a listing reads of a run: its labels as `run.started` gives them,
  // whether its log holds a terminal event, and its last append's place
  // among the store's appends.
  labels: Readonly<Record<string, string>> | undefined;
  ended: boolean;
  at: number;
}

const newLog = (): RunLog => ({
  events: [],
  seqs: new Map(),
  labels: undefined,
  ended: false,
  at: 0,
});

// Runs in the order of their last append, and the cursor is that append's
// place in the order. A page reads from the cursor on, or back from it with
// `newest`, passing over runs `req` leaves out.
function listRuns(
  runs: ReadonlyMap<RunId, RunLog>,
  req: ListRunsRequest,
): ListRunsResult {
  const {
    cursor,
    limit = Infinity,
    live = false,
    newest = false,
    labels,
  } = req;
  const from = cursor === undefined ? undefined : Number(cursor);
  const passed = (at: number): boolean =>
    from !== undefined && (newest ? at >= from : at <= from);
  const wanted = (run: RunLog): boolean =>
    !passed(run.at) && !(live && run.ended) && hasLabels(run.labels, labels);
  const all = [...runs.entries()];
  if (newest) all.reverse();
  const runIds: RunId[] = [];
  let last: number | undefined;
  for (const [runId, run] of all) {
    if (runIds.length >= limit) break;
    if (!wanted(run)) continue;
    runIds.push(runId);
    last = run.at;
  }
  return runsPage(runIds, last);
}

// The seq of each of the request's event ids already in the log.
function placed(log: RunLog, req: AppendRequest): Map<string, number> {
  const found = new Map<string, number>();
  for (const { id } of req.events) {
    const seq = log.seqs.get(id);
    if (seq !== undefined) found.set(id, seq);
  }
  return found;
}

// Writes `events`, which are frozen and hold their seqs.
function write(log: RunLog, events: readonly Event[]): void {
  log.labels ??= startedLabels(events, log.events.length);
  log.ended ||= endsRun(events);
  for (const event of events) {
    log.events.push(event);
    log.seqs.set(event.id, event.seq);
  }
}

// The events a read asks for, of a run's `events`.
function asked(events: readonly Event[], req: ReadRequest): Event[] {
  const { fromSeq = 1, limit = Infinity, maxBytes } = req;
  return withinBytes(eventsFrom(events, fromSeq, limit), maxBytes);
}

export function createLogStoreMemory(): LogStore {
  // Each append moves its run to the end, so the key order is the order of
  // last appends.
  const runs = new Map<RunId, RunLog>();
  let appends = 0;
  // The store never sees the lease port, so "current" is the greatest lease
  // it has accepted, by an append or a fencing append, whose run may have no
  // log.
  const leases = new Map<RunId, number>();
  const eventsOf = (runId: RunId): readonly Event[] =>
    runs.get(runId)?.events ?? [];

  // Synchronous from check to write, so concurrent appends cannot
  // interleave.
  const append = (request: AppendRequest): AppendResult => {
    const req = parsedAppend(request);
    const { runId, events } = req;
    const log: RunLog = runs.get(runId) ?? newLog();
    const state = {
      placed: placed(log, req),
      head: log.events.length,
      current: leases.get(runId),
    };
    const verdict = appendVerdict(state, req);
    if (verdict !== "write") return verdict;
    // Freezing throws for a value that cannot be frozen, such as a typed
    // array, so all of it comes before the first change.
    const kept = sequenced(events, log.events.length).map((e) => frozen(e));
    leases.set(runId, req.lease);
    if (events.length === 0) return { ok: true, head: log.events.length };
    write(log, kept);
    log.at = appends += 1;
    runs.delete(runId);
    runs.set(runId, log);
    return { ok: true, head: log.events.length };
  };
  return {
    append: (req, signal) => abortable(signal, () => append(req)),
    read: (req, signal) =>
      abortable(signal, () => asked(eventsOf(req.runId), req)),
    head: ({ runId }, signal) =>
      abortable(signal, () => eventsOf(runId).length),
    listRuns: (req, signal) => abortable(signal, () => listRuns(runs, req)),
    delete: ({ runId }, signal) =>
      abortable(signal, () => {
        runs.delete(runId);
        leases.delete(runId);
      }),
  };
}
