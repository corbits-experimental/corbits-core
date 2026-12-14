import type {
  CancelRequest,
  Failure,
  Labels,
  RunRow,
  RunsPage,
} from "@corbits-experimental/core-protocol";
import { HubError } from "./hub-error.ts";

// The runs a removal by labels takes, and the cancel it ends a live one
// with; without one a live run is refused `run-live`. Once `signal` aborts,
// the removal waits on no run to end: each it would wait on is refused with
// the last failure its removal was answered.
export interface RemoveRunsQuery {
  readonly labels: Labels;
  readonly cancel?: CancelRequest;
  readonly signal?: AbortSignal;
}

export interface ErasedRuns {
  readonly erased: readonly string[];
  readonly refused: readonly Refused[];
}

export interface DeletedRuns {
  readonly deleted: readonly string[];
  readonly refused: readonly Refused[];
}

interface Refused {
  readonly runId: string;
  readonly error: Failure;
}

// What erasing or deleting by labels calls of a hub client.
interface Client {
  runs(query: RunsQuery): Promise<RunsPage>;
  cancel(runId: string, cancel: CancelRequest): Promise<void>;
  erase(runId: string): Promise<void>;
  delete(runId: string): Promise<void>;
}

interface RunsQuery {
  readonly labels: Labels;
  readonly erased?: false;
  readonly cursor?: string;
}

// How a removal by labels takes each run. Erasing lists only the runs not
// yet erased whole; deleting lists those too, since a run erased whole
// still has its log. A delete is also asked again `run-busy`: the
// executor that ended the run may hold its lease a moment longer.
interface Removal {
  readonly method: "eraseRuns" | "deleteRuns";
  readonly listing: { readonly erased?: false };
  readonly remove: (client: Client, runId: string) => Promise<void>;
  readonly retried: ReadonlySet<string>;
}

const ENDED: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

// Every run of the listing `query` names, following its cursor: a page
// the hub filtered may be short, or empty, before the end.
async function listed(
  client: Client,
  query: RunsQuery,
  rows: readonly RunRow[] = [],
): Promise<RunRow[]> {
  const page = await client.runs(query);
  const all = [...rows, ...page.runs];
  if (page.cursor === undefined) return all;
  return listed(client, { ...query, cursor: page.cursor }, all);
}

const failureOf = (error: unknown): Failure => {
  if (!(error instanceof HubError)) throw error;
  return error.failure;
};

interface Rounds {
  readonly removed: string[];
  readonly refused: Refused[];
  readonly done: Set<string>;
}

// The first and the longest wait between removals asked of a run being
// cancelled: a pool that takes the cancel ends the run within milliseconds,
// and a node ends one no executor takes within seconds.
const RETRY_FIRST_MS = 50;
const RETRY_MAX_MS = 1_000;

// Resolves after `ms`, or as soon as `signal` aborts.
const later = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

// Removes a run once it has ended, asking again while it is refused with a
// code `removal` retries, until `signal` aborts. Each removal route settles
// the run's wait first, so a cancelled run nobody serves still ends, where
// a read alone would wait on it for ever; an executor that holds the run
// and never takes the cancel keeps it live, which only the signal bounds.
async function removedOnceEnded(
  client: Client,
  removal: Removal,
  runId: string,
  signal: AbortSignal | undefined,
  waitMs = RETRY_FIRST_MS,
): Promise<void> {
  try {
    await removal.remove(client, runId);
  } catch (error) {
    const { code = "" } = failureOf(error);
    if (!removal.retried.has(code) || signal?.aborted) throw error;
    await later(waitMs, signal);
    const next = Math.min(waitMs * 2, RETRY_MAX_MS);
    await removedOnceEnded(client, removal, runId, signal, next);
  }
}

// Cancels a live run. One that ended since it was listed, a child its
// cancelled parent's end cancelled or a run that finished meanwhile, is
// refused `run-ended`, and is removed as any ended run is.
async function cancelled(
  client: Client,
  runId: string,
  cancel: CancelRequest,
): Promise<void> {
  try {
    await client.cancel(runId, cancel);
  } catch (error) {
    if (failureOf(error).code !== "run-ended") throw error;
  }
}

// One run of a round: refused `run-live` when it is live and there is no
// cancel, else cancelled when live and removed once it has ended.
async function removeOne(
  client: Client,
  removal: Removal,
  row: RunRow,
  { cancel, signal }: Omit<RemoveRunsQuery, "labels">,
  rounds: Rounds,
): Promise<void> {
  const runId = row.runId ?? "";
  rounds.done.add(runId);
  const ended = ENDED.has(row.status);
  if (!ended && cancel === undefined) {
    const message = `run ${runId} has not ended: give ${removal.method} a cancel to end it first`;
    rounds.refused.push({ runId, error: { code: "run-live", message } });
    return;
  }
  try {
    if (!ended && cancel !== undefined) await cancelled(client, runId, cancel);
    await removedOnceEnded(client, removal, runId, signal);
    rounds.removed.push(runId);
  } catch (error) {
    rounds.refused.push({ runId, error: failureOf(error) });
  }
}

// Rounds of list, cancel and remove, until a round finds nothing it has
// not removed or been refused: a run started under the labels meanwhile,
// or a child a cancelled run left, is found by the next round. The runs of
// a round are taken one at a time, so a round asks the hub for one removal
// at a time.
async function round(
  client: Client,
  removal: Removal,
  query: RemoveRunsQuery,
  rounds: Rounds,
): Promise<void> {
  const rows = await listed(client, {
    labels: query.labels,
    ...removal.listing,
  });
  const left = rows.filter(({ runId = "" }) => !rounds.done.has(runId));
  if (left.length === 0) return;
  await left.reduce(
    (before, row) =>
      before.then(() => removeOne(client, removal, row, query, rounds)),
    Promise.resolve(),
  );
  await round(client, removal, query, rounds);
}

async function removed(
  client: Client,
  removal: Removal,
  query: RemoveRunsQuery,
): Promise<Rounds> {
  const rounds: Rounds = { removed: [], refused: [], done: new Set() };
  await round(client, removal, query, rounds);
  return rounds;
}

const ERASING: Removal = {
  method: "eraseRuns",
  listing: { erased: false },
  remove: (on, runId) => on.erase(runId),
  retried: new Set(["run-live"]),
};

const DELETING: Removal = {
  method: "deleteRuns",
  listing: {},
  remove: (on, runId) => on.delete(runId),
  retried: new Set(["run-live", "run-busy"]),
};

// `HubClient.eraseRuns`.
export async function eraseRuns(
  client: Client,
  query: RemoveRunsQuery,
): Promise<ErasedRuns> {
  const { removed: erased, refused } = await removed(client, ERASING, query);
  return { erased, refused };
}

// `HubClient.deleteRuns`.
export async function deleteRuns(
  client: Client,
  query: RemoveRunsQuery,
): Promise<DeletedRuns> {
  const { removed: deleted, refused } = await removed(client, DELETING, query);
  return { deleted, refused };
}
