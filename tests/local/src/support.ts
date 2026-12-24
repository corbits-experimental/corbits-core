// What the local tests share: a call's refusal.

import { Failed } from "@corbits-experimental/core";

// The `Failed` that `promise` rejects with; anything else fails the test.
export async function refusal(promise: Promise<unknown>): Promise<Failed> {
  const error = await promise.then(
    () => "resolved",
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof Failed)) throw new TypeError("not refused");
  return error;
}
