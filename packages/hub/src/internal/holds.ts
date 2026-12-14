import {
  reaches,
  type ClaimRequest,
  type ExecutorCredential,
  type RunId,
} from "@corbits-experimental/core-protocol";

// What claims decide from the time they are asked at, pure
// over the offers and claims heard and `now`, each in milliseconds: the
// claims driver (./claims.ts) reads the clock and does the waiting.

// How long a run a claim offered is held back from the next claims, so
// workers claiming at once do not all take the same runs. Advice only: the
// lease decides who runs it, and a release through this hub ends the hold.
export const HOLD_MS = 1_000;

// How long a claim counts as its executor serving what it named. Workers
// claim far more often, a full one with `max: 0`.
export const SERVED_MS = 30_000;

// Whether a run offered at `offeredAt` is still held back at `now`.
export const isHeld = (offeredAt: number | undefined, now: number): boolean =>
  offeredAt !== undefined && now - offeredAt < HOLD_MS;

// The offers standing once `runIds` are offered at `now`: the holds that ran
// out forgotten, so only recent offers are kept, and each run offered now
// held from `now`.
export function offered(
  at: ReadonlyMap<RunId, number>,
  runIds: readonly RunId[],
  now: number,
): Map<RunId, number> {
  const kept = new Map([...at].filter(([, when]) => isHeld(when, now)));
  for (const runId of runIds) kept.set(runId, now);
  return kept;
}

// How long until the earliest hold standing at `now` runs out: when a held
// claim that passed a held run over looks again. Undefined when none stands.
export function holdEndsInMs(
  at: Iterable<number>,
  now: number,
): number | undefined {
  const left = [...at]
    .map((when) => when + HOLD_MS - now)
    .filter((ms) => ms > 0);
  return left.length === 0 ? undefined : Math.min(...left);
}

// One credential's latest claim as the hub heard it, and when.
export interface ClaimHeard {
  readonly credential: ExecutorCredential;
  readonly claim?: Pick<ClaimRequest, "directors">;
  readonly claimedAt?: number;
}

// A run as a credential's reach reads it.
export type Address = Parameters<typeof reaches>[1];

// Whether a run counts as served at `now`: some claim heard within
// `SERVED_MS` reaches it and names its director, or names none. A hub that
// has heard no recent claim and has listened for less than `SERVED_MS`
// since `since` cannot tell, and counts every run served.
export function servesRun(
  heard: readonly ClaimHeard[],
  since: number,
  now: number,
  run: Address,
): boolean {
  const lately = (at: number | undefined): boolean =>
    at !== undefined && now - at < SERVED_MS;
  const recent = heard.filter((h) => lately(h.claimedAt));
  if (recent.length === 0 && lately(since)) return true;
  return recent.some(
    ({ credential, claim }) =>
      reaches(credential, run) &&
      (claim?.directors === undefined ||
        claim.directors.some((d) => d.ref === run.directorRef)),
  );
}
