import { setTimeout as sleep } from "node:timers/promises";
import type { Clock } from "@corbits-experimental/core-protocol";

// The only reads of the process's clock and randomness in the hub, and its
// timers. Everything else is handed the time as a fact (the hub's `Clock`,
// a `now`) and decides from it, answering how long to wait; these read the
// clock its owner gave none of, and do the waiting.

export const systemClock: Clock = () => new Date();

export const randomId = (): string => crypto.randomUUID();

// The process's own clock, for timing what no store sees (a stream's
// keepalive) whatever clock stamps the hub's events.
export const elapsedMs = (): number => Date.now();

// Resolves after `ms`, or at once when `signal` aborts.
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => {});
