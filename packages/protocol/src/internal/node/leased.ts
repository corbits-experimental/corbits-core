import type { Clock } from "../clock.ts";
import type { Ports } from "../ports/ports.ts";
import type { ExecutorId, RunId } from "../shapes/ids.ts";

// What the driver needs of a node: its stores, the id it acts under, and
// how it stamps the time and mints an event id.
export interface TaskNode {
  readonly ports: Pick<Ports, "logStore" | "lease" | "inbox"> &
    Partial<Pick<Ports, "blobs">>;
  readonly executorId: ExecutorId;
  readonly clock?: Clock;
  readonly ids?: () => string;
}

// What the lease answered the driver's acquire: the lease it holds, or
// why it holds none. A verdict decides on it as on any other fact.
export type LeaseAnswer =
  | { readonly held: number }
  | { readonly retired: true }
  | { readonly busy: true };

// Long enough for one append, short enough that a node that dies holding it
// does not keep the run's next executor waiting.
export const START_LEASE_TTL_MS = 5_000;

// How the lease goes back once the task is done, set as the task learns it.
export type Release = { unfinished?: boolean };

// Whose lease a task takes, for how long, and whether it fences the log.
export interface LeaseTask {
  readonly runId: RunId;
  readonly ttlMs: number;
  readonly fence?: boolean;
}

// The one way a node task takes a run's lease: acquire, then, for a task
// that fences, make the held lease the log's with an empty append before
// `body` reads anything, so a holder whose lease ran out can append no
// event (naming a blob, say) between the read and what the task removes.
// The head is asked first, so an id with no log is not fenced into the
// store. A refused fence means a newer lease is the log's: `busy`. The
// lease is released however `body` ends, as `release` says by then.
export async function leased<A>(
  node: TaskNode,
  task: LeaseTask,
  body: (lease: LeaseAnswer, release: Release) => Promise<A>,
  signal?: AbortSignal,
): Promise<A> {
  const { runId, ttlMs } = task;
  const { executorId } = node;
  const acquired = await node.ports.lease.acquire(
    { runId, executorId, ttlMs },
    signal,
  );
  if (!acquired.ok) {
    return body("retired" in acquired ? { retired: true } : { busy: true }, {});
  }
  const held = acquired.lease;
  const release: Release = {};
  try {
    const fenced =
      task.fence !== true || (await fence(node, runId, held, signal));
    return await body(fenced ? { held } : { busy: true }, release);
  } finally {
    await released(node, runId, held, release);
  }
}

async function fence(
  node: TaskNode,
  runId: RunId,
  lease: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const { logStore } = node.ports;
  if ((await logStore.head({ runId }, signal)) === 0) return true;
  return (await logStore.append({ runId, lease, events: [] }, signal)).ok;
}

async function released(
  node: TaskNode,
  runId: RunId,
  lease: number,
  release: Readonly<Release>,
): Promise<void> {
  try {
    // Not under `signal`: a caller that gave up still frees the lease.
    const { unfinished } = release;
    const how = unfinished === undefined ? {} : { unfinished };
    await node.ports.lease.release({ runId, lease, ...how });
  } catch {
    // Releasing is a courtesy; the lease runs out on its own.
  }
}
