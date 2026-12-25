import type {
  Inbox,
  LogStore,
  RunId,
} from "@corbits-experimental/core-protocol";

// Counts pushes (or appends) per run so a driver can tell whether anything
// arrived while its executor cycle ran, and parks a driver (or a watcher)
// until the next one does.
export class Wakeups {
  private readonly counts = new Map<RunId, number>();
  private readonly waiters = new Map<RunId, (() => void)[]>();

  count(runId: RunId): number {
    return this.counts.get(runId) ?? 0;
  }

  bump(runId: RunId): void {
    this.counts.set(runId, this.count(runId) + 1);
    for (const wake of this.waiters.get(runId) ?? []) wake();
    this.waiters.delete(runId);
  }

  // Resolves on the next push for `runId`, or when `stop` fires.
  wait(runId: RunId, stop: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.set(runId, [...(this.waiters.get(runId) ?? []), resolve]);
    const stopped = (): void => resolve();
    stop.addEventListener("abort", stopped, { once: true });
    if (stop.aborted) resolve();
    return promise.finally(() => stop.removeEventListener("abort", stopped));
  }

  // Every push, a fired timer's included, wakes the run's driver.
  notifying(inner: Inbox): Inbox {
    return {
      push: async (req, signal) => {
        const pushed = await inner.push(req, signal);
        if (pushed.ok) this.bump(req.runId);
        return pushed;
      },
      pull: (req, signal) => inner.pull(req, signal),
      ack: (req, signal) => inner.ack(req, signal),
      waiting: (req, signal) => inner.waiting(req, signal),
      listen: (signal) => inner.listen(signal),
      delete: (req, signal) => inner.delete(req, signal),
      close: (req, signal) => inner.close(req, signal),
    };
  }

  // Every accepted append wakes the run's watchers.
  appending(inner: LogStore): LogStore {
    return {
      append: async (req, signal) => {
        const result = await inner.append(req, signal);
        if (result.ok) this.bump(req.runId);
        return result;
      },
      read: (req, signal) => inner.read(req, signal),
      head: (req, signal) => inner.head(req, signal),
      listRuns: (req, signal) => inner.listRuns(req, signal),
      delete: (req, signal) => inner.delete(req, signal),
    };
  }
}
