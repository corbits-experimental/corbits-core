import type { Failure } from "../shapes/misc.ts";

// What an inbox answers a push for a run it closed, and what a blob store's
// `RunClosedError` carries: the run was erased whole or deleted, and its
// store takes nothing more for it.
export function runClosed(runId: string): Failure {
  return {
    code: "run-closed",
    message: `run ${runId} is closed: it was erased or deleted, and takes nothing more`,
  };
}

// How a blob store refuses a put for a run it closed, keeping nothing of
// it: `failure` is the `run-closed` a node answers for it.
export class RunClosedError extends Error {
  readonly failure: Failure;
  constructor(readonly runId: string) {
    const failure = runClosed(runId);
    super(failure.message);
    this.name = "RunClosedError";
    this.failure = failure;
  }
}
