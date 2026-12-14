import type { Failure } from "@corbits-experimental/core-protocol";

// A call the runtime refused: the Failure the hub answers the same call
// with, so a caller reads its `code` as a hub client reads the status.
export class LocalError extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}
