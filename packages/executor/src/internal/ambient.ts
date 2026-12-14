import { setTimeout as sleep } from "node:timers/promises";
import type { Clock } from "@corbits-experimental/core-protocol";

// The only reads of the process's clock and randomness in the executor,
// and its one pause.
// Everything else is handed them: the clock and id minter its owner gave
// (or these), and `elapsedMs`, which times a cycle's linger on the
// process's own clock whatever clock stamps its events.

export const systemClock: Clock = () => new Date();

export const randomId = (): string => crypto.randomUUID();

export const elapsedMs = (): number => Date.now();

// Resolves after `ms`, or at once when `signal` aborts.
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => {});
