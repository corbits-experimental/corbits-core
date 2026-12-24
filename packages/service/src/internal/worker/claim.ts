import {
  FORMAT,
  reachable,
  RemoteError,
  type Claimed,
  type ClaimRequest,
  type Director,
  type DirectorId,
  type ExecutorIdentity,
  type RemotePorts,
} from "@corbits-experimental/core-protocol";

export interface ClaimOptions {
  readonly remote: RemotePorts;
  // Named in a refusal, so the message says which hub refused.
  readonly endpoint: string;
  readonly directors: readonly Director[];
  readonly previous: readonly Director[];
}

// `waitMs`: how long the hub may hold the claim with nothing to offer.
export type Claim = (
  max: number,
  waitMs: number,
  signal: AbortSignal,
) => Promise<Claimed>;

// `work.identity`: who this worker's token is, read before it claims.
export type Identify = (signal: AbortSignal) => Promise<ExecutorIdentity>;

// The hub refusing this worker, which no retry fixes: its token, or the
// format it writes. The message says what to give the worker.
export class Refused extends Error {}

// Each director's ref and hash, and of every director it reaches through
// `Director.directors`, so the hub offers this worker only runs it resolves.
const served = (directors: readonly Director[]): DirectorId[] =>
  reachable(directors).map(({ ref, hash }) => ({ ref, hash }));

// Every 4xx but the two that ask to be tried again.
const refusing = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

// A refusal no retry fixes as `Refused`, saying what the hub said of it
//; an answer that is not a hub's problem is most likely
// another server's, at a wrong endpoint.
function refusedBy(endpoint: string, error: unknown): unknown {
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

// `work.identity` and `work.claim`: who the worker's token
// is, and the runs offered to it, saying the format it writes.
export function workCalls(options: ClaimOptions): {
  readonly identify: Identify;
  readonly claim: Claim;
} {
  const { remote, endpoint } = options;
  const fixed = {
    format: FORMAT,
    directors: served(options.directors),
    previous: served(options.previous),
  };
  const refusals =
    <T>(ask: () => Promise<T>) =>
    async (): Promise<T> => {
      try {
        return await ask();
      } catch (error) {
        throw refusedBy(endpoint, error);
      }
    };
  return {
    identify: (signal) => refusals(() => remote.work.identity(signal))(),
    claim: (max, waitMs, signal) => {
      const body = {
        ...fixed,
        max,
        ...(waitMs > 0 ? { waitMs } : {}),
      } satisfies ClaimRequest;
      return refusals(() => remote.work.claim(body, signal))();
    },
  };
}
