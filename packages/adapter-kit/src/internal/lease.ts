// What the lease stores that count expiry in milliseconds do the same way
//.

import type { ReleaseRequest } from "@corbits-experimental/core-protocol";

// The lease after `previous`, 1 for a run's first.
export const nextLease = (previous: number | undefined): number =>
  (previous ?? 0) + 1;

// The expiry of a retired lease (a deleted run's), given to no one again.
export const RETIRED_EXPIRY = -1;

// A released lease's expiry: RETIRED_EXPIRY when retired, the release's time
// when released unfinished, and 0 when released clean. So a lease is
// abandoned exactly when its expiry has passed and is above 0: one released
// unfinished, as one that ran out, until the next acquire.
export function releasedExpiry(req: ReleaseRequest, now: number): number {
  if (req.retire === true) return RETIRED_EXPIRY;
  return req.unfinished === true ? now : 0;
}
