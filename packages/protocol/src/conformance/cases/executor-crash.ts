import type { LogStore } from "../../internal/ports/log-store.ts";

// A log store that dies at an append, for the cases a scenario cannot
// script (the module cases, whose modules are code).

type Fault = "before" | "after";

class Crash extends Error {}

// Throws on the n-th batch appended (1-based; fencing appends do not count):
// `before` leaves the store untouched, `after` commits the batch and then
// dies, as a process exiting between the write and its acknowledgement
// would.
export function faulty(
  store: LogStore,
  at: number,
  fault: Fault,
): LogStore & { readonly fired: boolean } {
  let count = 0;
  let fired = false;
  return {
    ...store,
    get fired(): boolean {
      return fired;
    },
    append: async (req, signal) => {
      if (req.events.length > 0) count += 1;
      if (count !== at || fired || req.events.length === 0) {
        return store.append(req, signal);
      }
      fired = true;
      if (fault === "after") await store.append(req, signal);
      throw new Crash(`crash ${fault} append ${String(at)}`);
    },
  };
}

export async function crashed(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return false;
  } catch (error) {
    return error instanceof Crash;
  }
}
