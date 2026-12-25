import {
  nextLease,
  releasedExpiry,
  RETIRED_EXPIRY,
  timeoutSchedule,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  type Abandoned,
  type AbandonedRequest,
  type AcquireRequest,
  type AcquireResult,
  type Clock,
  type ExecutorId,
  type Holder,
  type Lease,
  type ReleaseRequest,
  type ReleaseResult,
  type RenewRequest,
  type RenewResult,
  type RunId,
} from "@corbits-experimental/core-protocol";

export interface LeaseMemoryOptions {
  clock?: Clock;
}

// A run's lease, kept after release (without `executorId`) so the next
// lease is still greater than every one this run has handed out.
interface Row {
  executorId?: ExecutorId;
  lease: number;
  // Once released, the kit's `releasedExpiry`.
  expires: number;
}

// Every lease that ran out, unreleased or released unfinished, the longest
// ago first, or `runId`'s alone.
function abandoned(
  rows: Map<RunId, Row>,
  now: number,
  { limit, runId: only }: AbandonedRequest,
): Abandoned[] {
  return [...rows.entries()]
    .filter(
      ([runId, row]) =>
        (only === undefined || runId === only) &&
        row.expires > 0 &&
        row.expires <= now,
    )
    .toSorted(([, a], [, b]) => a.expires - b.expires)
    .slice(0, limit)
    .map(([runId, row]) => ({
      runId,
      lease: row.lease,
      waitedMs: now - row.expires,
    }));
}

const expiresAt = (row: Row): string => new Date(row.expires).toISOString();

// The live lease a row holds at `now`, if any.
function holderOf(row: Row | undefined, now: number): Holder | undefined {
  if (row?.executorId === undefined || row.expires <= now) return undefined;
  const { executorId, lease } = row;
  return { executorId, lease, expiresAt: expiresAt(row) };
}

// Wakes on a release left unfinished, which calls every listener, or when
// the earliest live lease runs out; a listener aborted is forgotten.
function listen(
  rows: Map<RunId, Row>,
  listeners: Set<() => void>,
  now: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const later = [...rows.values()]
      .filter((row) => row.executorId !== undefined && row.expires > now)
      .map((row) => row.expires - now);
    const wake = (): void => {
      cancel();
      listeners.delete(wake);
      signal.removeEventListener("abort", wake);
      resolve();
    };
    const cancel =
      later.length === 0
        ? (): void => {}
        : timeoutSchedule(wake, Math.min(...later));
    listeners.add(wake);
    signal.addEventListener("abort", wake, { once: true });
  });
}

// A lease that is not the run's last is stale: it changes nothing and
// says so. The last one retires however it stands, and releases once.
function release(
  rows: Map<RunId, Row>,
  listeners: Set<() => void>,
  now: number,
  req: ReleaseRequest,
): ReleaseResult {
  const row = rows.get(req.runId);
  if (row?.lease !== req.lease) return { ok: false, error: "LeaseLost" };
  if (req.retire !== true && row.executorId === undefined) return { ok: true };
  rows.set(req.runId, { lease: row.lease, expires: releasedExpiry(req, now) });
  if (req.unfinished === true) for (const wake of listeners) wake();
  return { ok: true };
}

// Each operation is synchronous, so it is atomic.
export function createLeaseMemory(options: LeaseMemoryOptions = {}): Lease {
  const { clock = (): Date => new Date() } = options;
  const rows = new Map<RunId, Row>();
  const listeners = new Set<() => void>();
  const live = (runId: RunId): Holder | undefined =>
    holderOf(rows.get(runId), clock().getTime());

  const acquire = (req: AcquireRequest): AcquireResult => {
    const { runId, executorId, ttlMs } = req;
    const row = rows.get(runId);
    if (row?.expires === RETIRED_EXPIRY) return { ok: false, retired: true };
    const heldBy = live(runId)?.executorId;
    if (heldBy !== undefined) return { ok: false, heldBy };
    const granted = {
      executorId,
      lease: nextLease(row?.lease),
      expires: clock().getTime() + ttlMs,
    };
    rows.set(runId, granted);
    return { ok: true, lease: granted.lease, expiresAt: expiresAt(granted) };
  };
  const renew = (req: RenewRequest): RenewResult => {
    const row = rows.get(req.runId);
    if (row === undefined || live(req.runId)?.lease !== req.lease) {
      return { ok: false, error: "LeaseLost" };
    }
    row.expires = clock().getTime() + req.ttlMs;
    return { ok: true, expiresAt: expiresAt(row) };
  };
  return {
    acquire: (req, signal) => abortable(signal, () => acquire(req)),
    renew: (req, signal) => abortable(signal, () => renew(req)),
    release: (req, signal) =>
      abortable(signal, () => release(rows, listeners, clock().getTime(), req)),
    abandoned: (req, signal) =>
      abortable(signal, () => abandoned(rows, clock().getTime(), req)),
    holder: ({ runId }, signal) => abortable(signal, () => live(runId)),
    listen: (signal) =>
      abortable(signal, () =>
        listen(rows, listeners, clock().getTime(), signal),
      ),
  };
}
