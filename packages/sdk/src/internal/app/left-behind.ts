import type { Stores } from "../local/stores.ts";

/** Of stores in a file: gives back the leases that dead processes left there under this name, or says `false` where another process has the file open. */
export const leftBehind = new WeakMap<
  Stores["lease"],
  (executorId: string) => boolean
>();

/** Takes back what a dead process left under the name this one goes by, and gives that name: the same each time, unless one was given. */
export function takeBack(
  {
    stores,
    executorId = "alone",
  }: { readonly stores: Stores; readonly executorId?: string },
  warn: (message: string) => void,
): { readonly executorId: string } {
  const back = leftBehind.get(stores.lease);
  if (!back) {
    throw new TypeError("runtime: reclaim needs the stores sqlite(..) gives");
  }
  if (!back(executorId)) {
    warn(
      "reclaim: the file is open elsewhere too, so nothing is taken back: a run that a killed one left goes on once its lease has run out",
    );
  }
  return { executorId };
}
