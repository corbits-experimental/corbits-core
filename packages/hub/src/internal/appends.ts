import type { RunId } from "@corbits-experimental/core-protocol";

export const ANY: unique symbol = Symbol("any run");

// Appends by another hub process wake no one here, so a waiter reads the
// store again this often.
const POLL_MS = 500;

// Wakes the streams of a run, and the feeds, when this process appends to
// it.
export class Appends {
  private readonly waiters = new Map<RunId | typeof ANY, Set<() => void>>();

  notify(runId: RunId): void {
    const keys: (RunId | typeof ANY)[] = [runId, ANY];
    for (const key of keys) {
      for (const wake of this.waiters.get(key) ?? []) wake();
    }
  }

  // Resolves on the next append to `runId`, or to any run when it is
  // `ANY`, after POLL_MS, or on abort.
  wait(runId: RunId | typeof ANY, signal: AbortSignal): Promise<void> {
    const set = this.waiters.get(runId) ?? new Set();
    this.waiters.set(runId, set);
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
        set.delete(wake);
        if (set.size === 0) this.waiters.delete(runId);
        resolve();
      };
      const timer = setTimeout(wake, POLL_MS);
      set.add(wake);
      signal.addEventListener("abort", wake, { once: true });
      if (signal.aborted) wake();
    });
  }
}
