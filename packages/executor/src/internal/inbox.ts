import {
  fillEvents,
  type ExecutorPorts,
  type RunId,
} from "@corbits-experimental/core-protocol";
import { pause } from "./ambient.ts";
import type { Pulled } from "./batch.ts";

interface InboxDeps {
  // An input whose node spilled it is filled from `blobs`.
  readonly ports: Pick<ExecutorPorts, "inbox" | "blobs">;
  readonly runId: RunId;
  readonly lease: { readonly halt: AbortSignal };
}

// Caps one waiting pull. Not a poll interval: a settling port call ends the
// wait early through its abort signal, and an empty pull is simply re-issued.
const PULL_WAIT_MS = 30_000;

// How many inputs one pull takes.
const PULL_BATCH = 32;

// How long a failed waiting pull rests before the next.
const PULL_RETRY_MS = 1_000;

// How long a cycle at rest waits for an input before it ends `idle`, and
// the longest one pull of that wait may hold: half the lease's TTL, so a
// channel that carries one call at a time still renews the lease.
export interface Linger {
  readonly ms: number;
  readonly pullMs: number;
}

// What a cycle's rest comes to at `now`: how long its next pull may wait,
// what is left of the linger, at most one pull's share, and 0 once it is
// spent, or `moving`, with calls in flight or the run ended; and `until`,
// when the rest stops lingering, set at the first pull of a rest.
export function restWait(
  linger: Linger,
  rest: { readonly moving: boolean; readonly until?: number },
  now: number,
): { readonly waitMs: number; readonly until?: number } {
  const { ms, pullMs } = linger;
  const { moving, until } = rest;
  if (moving || ms === 0) {
    return until === undefined ? { waitMs: 0 } : { waitMs: 0, until };
  }
  const ends = until ?? now + ms;
  return { waitMs: Math.max(Math.min(ends - now, pullMs), 0), until: ends };
}

// A cycle's rest: when it stops lingering, none while it is not at rest.
// `now` reads the time `restWait` is asked at.
export class Rest {
  private until: number | undefined;

  constructor(
    private readonly linger: Linger,
    private readonly now: () => number,
  ) {}

  // How long the next pull may wait (`restWait`).
  next(moving: boolean): number {
    const { ms } = this.linger;
    if (moving || ms === 0) return 0;
    const rest =
      this.until === undefined ? { moving } : { moving, until: this.until };
    const { waitMs, until } = restWait(this.linger, rest, this.now());
    this.until = until;
    return waitMs;
  }

  // Something moved the run: its next rest lingers anew.
  reset(): void {
    this.until = undefined;
  }
}

// A pull or ack that rejects because this executor halted ends the run; one
// cut short by `wake` (a call settled) is empty. So, after a pause, is any
// failed waiting pull: calls are in flight, and the lease decides whether
// the stores are gone. With no call in flight a cycle at rest pulls with
// `restMs`, the wait its linger leaves (0: none).
export async function pullInputs(
  deps: InboxDeps,
  wake: AbortSignal | undefined,
  restMs: number,
): Promise<Pulled[] | "lost"> {
  const { ports, runId, lease } = deps;
  const { inbox, blobs } = ports;
  const { halt } = lease;
  const signal = wake ? AbortSignal.any([halt, wake]) : halt;
  const wait = wake ? PULL_WAIT_MS : restMs;
  const waitMs = wait > 0 ? { waitMs: wait } : {};
  try {
    const pulled = await inbox.pull(
      { runId, max: PULL_BATCH, ...waitMs },
      signal,
    );
    // A wake cuts short the wait, not the reading of what was pulled.
    const filled = blobs
      ? (await fillEvents(blobs, runId, pulled, halt)).events
      : pulled;
    return pulled.map((input, i) => ({ input, filled: filled[i] ?? input }));
  } catch (error) {
    if (halt.aborted) return "lost";
    if (wake === undefined) throw error;
    await pause(PULL_RETRY_MS, signal);
    return [];
  }
}

export async function ackInputs(
  deps: InboxDeps,
  inputIds: string[],
): Promise<boolean> {
  if (inputIds.length === 0) return true;
  const { ports, runId, lease } = deps;
  try {
    await ports.inbox.ack({ runId, inputIds }, lease.halt);
    return true;
  } catch (error) {
    if (lease.halt.aborted) return false;
    throw error;
  }
}
