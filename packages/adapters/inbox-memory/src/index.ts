import {
  abortable,
  type Clock,
  type Inbox,
  type NewInput,
  type PushResult,
  runClosed,
  type RunId,
  type Waiting,
  type WaitingRequest,
  withinBytes,
} from "@corbits-experimental/core-protocol";

export interface InboxMemoryOptions {
  // When a delayed input falls due; the system clock unless given.
  clock?: Clock;
}

interface Queued {
  readonly input: NewInput;
  // When it may be delivered: its push, or its `notBefore`.
  readonly due: number;
}

// setTimeout fires at once for a delay past 2^31-1 ms, so a longer one is
// capped there; whoever waits that long looks again when it fires.
const MAX_DELAY = 2 ** 31 - 1;

// Each run's queued inputs, in push order.
class Queues {
  private readonly queues = new Map<RunId, Queued[]>();
  private readonly waiters = new Map<RunId, Set<() => void>>();
  private readonly listeners = new Set<() => void>();
  readonly closed = new Set<RunId>();

  constructor(readonly clock: Clock) {}

  queue(runId: RunId): Queued[] {
    return this.queues.get(runId) ?? [];
  }

  due(runId: RunId): NewInput[] {
    const now = this.clock().getTime();
    return this.queue(runId).flatMap((q) => (q.due <= now ? [q.input] : []));
  }

  // Resolves on the run's next push, after `waitMs`, or on abort, whichever
  // comes first; the caller reads the queue again either way.
  arrival(
    runId: RunId,
    waitMs: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const waiters = this.waiters.get(runId) ?? new Set();
    this.waiters.set(runId, waiters);
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        waiters.delete(wake);
        if (waiters.size === 0) this.waiters.delete(runId);
        signal?.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, Math.min(waitMs, MAX_DELAY));
      waiters.add(wake);
      signal?.addEventListener("abort", wake, { once: true });
    });
  }

  enqueue(runId: RunId, input: NewInput, notBefore?: string): void {
    const { inputId } = input.data;
    if (this.queue(runId).some((q) => q.input.data.inputId === inputId)) return;
    const due =
      notBefore === undefined ? this.clock().getTime() : Date.parse(notBefore);
    const queued = { input: structuredClone(input), due };
    this.queues.set(runId, [...this.queue(runId), queued]);
    for (const wake of this.waiters.get(runId) ?? []) wake();
    for (const wake of this.listeners) wake();
  }

  // Resolves on the next push to any run, or when the earliest input still
  // delayed falls due; a listener aborted is forgotten.
  listen(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const now = this.clock().getTime();
      const later = [...this.queues.values()]
        .flat()
        .map((q) => q.due - now)
        .filter((ms) => ms > 0);
      const wake = (): void => {
        clearTimeout(timer);
        this.listeners.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer =
        later.length === 0
          ? undefined
          : setTimeout(wake, Math.min(...later, MAX_DELAY));
      this.listeners.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  acknowledge(runId: RunId, inputIds: readonly string[]): void {
    const acked = new Set(inputIds);
    const left = this.queue(runId).filter(
      (q) => !acked.has(q.input.data.inputId),
    );
    if (left.length === 0) this.queues.delete(runId);
    else this.queues.set(runId, left);
  }

  drop(runId: RunId): void {
    this.queues.delete(runId);
  }

  // Dropped and closed for good; a pull held on the run answers now.
  close(runId: RunId): void {
    this.closed.add(runId);
    this.drop(runId);
    for (const wake of this.waiters.get(runId) ?? []) wake();
  }

  // The runs with an input due now, or `runId` alone, the one due earliest
  // first.
  waiting({ limit, runId: only }: WaitingRequest): Waiting[] {
    const now = this.clock().getTime();
    return [...this.queues.entries()]
      .flatMap(([runId, queued]) => {
        if (only !== undefined && runId !== only) return [];
        const first = Math.min(...queued.map((q) => q.due));
        return first <= now ? [{ runId, waitedMs: now - first }] : [];
      })
      .toSorted((a, b) => b.waitedMs - a.waitedMs)
      .slice(0, limit);
  }
}

// An empty pull waits for a push, or for the next delayed input to fall
// due, whichever is sooner.
async function take(
  queues: Queues,
  { runId, max, waitMs }: { runId: RunId; max: number; waitMs: number },
  signal: AbortSignal | undefined,
): Promise<NewInput[]> {
  if (queues.due(runId).length === 0 && waitMs > 0) {
    const now = queues.clock().getTime();
    const dues = queues.queue(runId).map((q) => q.due - now);
    const next = Math.min(...dues, waitMs);
    await queues.arrival(runId, Math.max(next, 0), signal);
  }
  return structuredClone(queues.due(runId).slice(0, max));
}

// Pull does not remove: an input stays queued until acked, so one the
// executor pulled but never recorded comes back on the next pull.
export function createInboxMemory(options: InboxMemoryOptions = {}): Inbox {
  const queues = new Queues(options.clock ?? ((): Date => new Date()));
  return {
    push: ({ runId, input, notBefore }, signal) =>
      abortable(signal, (): PushResult => {
        if (queues.closed.has(runId))
          return { ok: false, error: runClosed(runId) };
        queues.enqueue(runId, input, notBefore);
        return { ok: true };
      }),
    pull: ({ runId, max, waitMs = 0, maxBytes }, signal) =>
      abortable(signal, async () =>
        withinBytes(
          await take(queues, { runId, max, waitMs }, signal),
          maxBytes,
        ),
      ),
    ack: ({ runId, inputIds }, signal) =>
      abortable(signal, () => queues.acknowledge(runId, inputIds)),
    waiting: (req, signal) => abortable(signal, () => queues.waiting(req)),
    listen: (signal) => abortable(signal, () => queues.listen(signal)),
    delete: ({ runId }, signal) => abortable(signal, () => queues.drop(runId)),
    close: ({ runId }, signal) => abortable(signal, () => queues.close(runId)),
  };
}
