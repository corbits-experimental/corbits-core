import type { Inbox, Lease } from "@corbits-experimental/core-protocol";
import { pause } from "./ambient.ts";

// How long the loop rests after a listen that failed for a reason other
// than the hub closing, so a store that is down is not asked in a spin.
const FAILED_MS = 1_000;

// The one listen loop of a hub process: it listens to the
// inbox and the lease at once and wakes every held call when either says
// something may have changed. A wake is no fact: each waiter looks again
// at the stores, which stay the truth. The loop runs only while someone
// waits, and listens again before it wakes them, so a change made while
// they look wakes them once more: subscribe, then look.
export class Changes {
  private readonly waiters = new Set<() => void>();
  private running = false;

  constructor(
    private readonly ports: {
      readonly inbox: Pick<Inbox, "listen">;
      readonly lease: Pick<Lease, "listen">;
    },
    private readonly closing: AbortSignal,
    private readonly onError: (error: unknown) => void,
  ) {}

  // Resolves at the first wake after this call, or when `signal` or the
  // hub's closing aborts.
  next(signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = AbortSignal.any([signal, this.closing]);
    const wake = (): void => {
      this.waiters.delete(wake);
      done.removeEventListener("abort", wake);
      resolve();
    };
    if (done.aborted) {
      resolve();
      return promise;
    }
    this.waiters.add(wake);
    done.addEventListener("abort", wake, { once: true });
    if (!this.running) {
      this.running = true;
      void this.loop(this.round());
    }
    return promise;
  }

  // One listen on both ports: whichever resolves first ends it, and the
  // other is aborted.
  private round(): Promise<void> {
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, this.closing]);
    const { inbox, lease } = this.ports;
    return Promise.race([inbox.listen(signal), lease.listen(signal)]).finally(
      () => {
        stop.abort();
      },
    );
  }

  // Waits out a round, then, while anyone waits, starts the next before it
  // wakes them.
  private async loop(round: Promise<void>): Promise<void> {
    await this.outlast(round);
    if (this.waiters.size === 0 || this.closing.aborted) {
      this.running = false;
      return;
    }
    const next = this.round();
    // A waiter leaves the set as it wakes, which a Set's iteration allows.
    for (const wake of this.waiters) wake();
    return this.loop(next);
  }

  private async outlast(round: Promise<void>): Promise<void> {
    try {
      await round;
    } catch (error) {
      if (this.closing.aborted) return;
      this.onError(error);
      await pause(FAILED_MS, this.closing);
    }
  }
}
