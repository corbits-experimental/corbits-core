import type {
  ExecutorId,
  ExecutorPorts,
  RunId,
} from "@corbits-experimental/core-protocol";
import { elapsedMs } from "./ambient.ts";

export interface HeldLease {
  readonly lease: number;
  // Fires on lease loss or executor stop: stop touching the run.
  readonly halt: AbortSignal;
  // The store fenced this executor out; the lease is no longer ours to release.
  lose(): void;
  release(unfinished: boolean): Promise<void>;
}

export interface LeaseRequest {
  readonly lease: ExecutorPorts["lease"];
  readonly runId: RunId;
  readonly executorId: ExecutorId;
  readonly ttlMs: number;
  readonly stop: AbortSignal;
  // This executor's leases the store never confirmed released, by run.
  readonly kept: Map<RunId, number>;
}

const UNSTOPPABLE = new AbortController().signal;

// A lease this executor could not release is still its own: renewed, not
// waited out. Taken from `kept` before any await, so only one
// cycle renews it; put back while the store is out of reach.
async function take(req: LeaseRequest): Promise<number | undefined> {
  const { lease, runId, executorId, ttlMs, stop, kept } = req;
  const own = kept.get(runId);
  kept.delete(runId);
  if (own !== undefined) {
    try {
      const renewed = await lease.renew({ runId, lease: own, ttlMs }, stop);
      if (renewed.ok) return own;
    } catch (error) {
      kept.set(runId, own);
      throw error;
    }
  }
  const got = await lease.acquire({ runId, executorId, ttlMs }, stop);
  return got.ok ? got.lease : undefined;
}

// How often a held lease is renewed: at half its TTL, so one renewal may
// fail or be slow and the next still lands before the lease runs out. A timer
// fires at once for a delay past 2^31-1 ms, so a longer one is capped there.
export const renewEveryMs = (ttlMs: number): number =>
  Math.min(ttlMs / 2, 2 ** 31 - 1);

// Renews `held` each time it is called. A lease runs out `ttlMs` after the
// request that last took or renewed it was sent (`start` for the first):
// a renewal refused loses it, and so does one still unconfirmed when it
// runs out, as if refused (exec.lost); only the store's fencing would
// catch a late write after that.
function renewer(
  req: LeaseRequest,
  held: number,
  start: number,
  renewing: AbortSignal,
  lose: (known: boolean) => void,
): () => Promise<void> {
  const { lease, runId, ttlMs } = req;
  let expires = start + ttlMs;
  return async (): Promise<void> => {
    const sent = elapsedMs();
    if (sent >= expires) {
      lose(false);
      return;
    }
    try {
      const renewed = await lease.renew(
        { runId, lease: held, ttlMs },
        renewing,
      );
      if (renewed.ok) expires = Math.max(expires, sent + ttlMs);
      else lose(true);
    } catch {
      if (!renewing.aborted) lose(false);
    }
  };
}

// Acquires and keeps renewing every `renewEveryMs`. Undefined means another
// executor holds it.
export async function holdLease(
  req: LeaseRequest,
): Promise<HeldLease | undefined> {
  const { lease, runId, ttlMs, stop, kept } = req;
  const start = elapsedMs();
  const held = await take(req);
  if (held === undefined) return undefined;
  const lost = new AbortController();
  // The store said the lease is no longer current: nothing to keep.
  let gone = false;
  const lose = (known: boolean): void => {
    gone ||= known;
    lost.abort();
  };
  const released = new AbortController();
  const halt = AbortSignal.any([lost.signal, stop]);
  const renewing = AbortSignal.any([halt, released.signal]);
  const renew = renewer(req, held, start, renewing, lose);
  const timer = setInterval(() => void renew(), renewEveryMs(ttlMs));

  return {
    lease: held,
    halt,
    lose: (): void => lose(true),
    release: async (unfinished): Promise<void> => {
      clearInterval(timer);
      released.abort();
      // Kept unless the store confirms it: a lease lost to an unconfirmed
      // renewal may still be this executor's.
      const keep = (): void => void kept.set(runId, held);
      if (gone) return;
      if (lost.signal.aborted) keep();
      else
        await lease
          .release({ runId, lease: held, unfinished }, UNSTOPPABLE)
          .catch(keep);
    },
  };
}

// What `call` answers, or undefined when it rejected because the run halted
// meanwhile: not a crash, just over.
export async function unlessHalted<T>(
  halt: AbortSignal,
  call: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (halt.aborted) return undefined;
    throw error;
  }
}
