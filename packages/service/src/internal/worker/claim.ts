import {
  FORMAT,
  reachable,
  RemoteError,
  type ClaimRequest,
  type Director,
  type DirectorId,
} from "@corbits-experimental/core-protocol";

// The hub refusing this worker, which no retry fixes: its token, or the
// format it writes. The message says what to give the worker.
export class Refused extends Error {}

/** What every claim says: the format this worker writes, and each director's ref and hash, and of every director it reaches through `Director.directors`, so the hub offers it only runs it resolves. */
export type Offer = Pick<ClaimRequest, "format" | "directors" | "previous">;
const served = (directors: readonly Director[]): DirectorId[] =>
  reachable(directors).map(({ ref, hash }) => ({ ref, hash }));
export const offerOf = (
  uses: readonly Director[],
  previous: readonly Director[],
): Offer => ({
  format: FORMAT,
  directors: served(uses),
  previous: served(previous),
});

// Every 4xx but the two that ask to be tried again.
const refusing = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

// A refusal no retry fixes as `Refused`, saying what the hub said of it
//; an answer that is not a hub's problem is most likely
// another server's, at a wrong endpoint.
export function refusedBy(endpoint: string, error: unknown): unknown {
  if (!(error instanceof RemoteError) || !refusing(error.status)) return error;
  const what = error.status === 401 ? "this worker's token" : "this worker";
  const said =
    error.problem?.detail ??
    error.problem?.error ??
    "not a hub's answer, so check endpoint";
  return new Refused(
    `the hub at ${endpoint} refused ${what} (${String(error.status)}): ${said}`,
  );
}
