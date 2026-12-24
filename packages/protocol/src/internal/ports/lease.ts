import { type } from "arktype";
import { ExecutorId, RunId } from "../shapes/ids.ts";
import { safeInteger } from "../shapes/misc.ts";

// A run's lease is numbered: 1 for its first, and each acquire one more than
// the last, so a log store fences out a writer whose lease was handed over
// by comparing numbers.
export const LeaseNumber = safeInteger(1);

export const AcquireRequest = type({
  runId: RunId,
  executorId: ExecutorId,
  ttlMs: safeInteger(1),
});
export type AcquireRequest = typeof AcquireRequest.infer;

// `retired`: the run was deleted, and its id is given to no one again.
export type AcquireResult =
  | { ok: true; lease: number; expiresAt: string }
  | { ok: false; heldBy: ExecutorId }
  | { ok: false; retired: true };

export const RenewRequest = type({
  runId: RunId,
  lease: LeaseNumber,
  ttlMs: safeInteger(1),
});
export type RenewRequest = typeof RenewRequest.infer;

export type RenewResult =
  { ok: true; expiresAt: string } | { ok: false; error: "LeaseLost" };

// `unfinished`: the holder leaves work behind (a start to decide, duties
// owed, a cycle that did not end), so the run is listed as abandoned until
// the next acquire. `retire`: the run is being deleted,
// so the lease is given to no one again and the run is never abandoned.
export const ReleaseRequest = type({
  runId: RunId,
  lease: LeaseNumber,
  "unfinished?": "boolean",
  "retire?": "boolean",
});
export type ReleaseRequest = typeof ReleaseRequest.infer;

// `LeaseLost`: `lease` is not the last lease handed out for the run, so
// the release changed nothing; a deleter whose lease ran out and was taken
// over learns here that its retire did not happen.
export type ReleaseResult = { ok: true } | { ok: false; error: "LeaseLost" };

// `runId`: that run alone, listed if it is abandoned.
export const AbandonedRequest = type({
  limit: safeInteger(1),
  "runId?": RunId,
});
export type AbandonedRequest = typeof AbandonedRequest.infer;

// A run listed as abandoned: the lease last handed out for it, and how long
// ago, by the store's own clock, it ran out or was released unfinished.
export interface Abandoned {
  runId: RunId;
  lease: number;
  waitedMs: number;
}

export const HolderRequest = type({ runId: RunId });
export type HolderRequest = typeof HolderRequest.infer;

// Who holds a run's lease now, with which lease and until when.
export interface Holder {
  executorId: ExecutorId;
  lease: number;
  expiresAt: string;
}

// `abandoned` lists the runs whose lease ran out unreleased or was
// released unfinished, and has not been acquired since, longest abandoned
// first: how a node finds the work a holder left, and how long it has
// waited, counted by the store so that nodes on skewed clocks agree. `holder` answers the
// live lease of a run, and nothing for one that ran out, was released or
// was never held: how a node checks that a call on a run comes from its
// holder. `listen` resolves after a change at
// or after the call, a run abandoned (a lease run out, or released
// unfinished), and may resolve with nothing changed; it rejects with an
// AbortError on abort. Only the node calls it, to know when to look again
// with `abandoned`, which stays the truth; it is no remote operation.
export interface Lease {
  acquire(req: AcquireRequest, signal?: AbortSignal): Promise<AcquireResult>;
  renew(req: RenewRequest, signal?: AbortSignal): Promise<RenewResult>;
  release(req: ReleaseRequest, signal?: AbortSignal): Promise<ReleaseResult>;
  abandoned(req: AbandonedRequest, signal?: AbortSignal): Promise<Abandoned[]>;
  holder(req: HolderRequest, signal?: AbortSignal): Promise<Holder | undefined>;
  listen(signal: AbortSignal): Promise<void>;
}
