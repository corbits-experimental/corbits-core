import type { Schedule } from "@corbits-experimental/core-adapter-kit";
import {
  serveDuties,
  type Clock,
  type DutyNode,
  type RunId,
  type RunState,
} from "@corbits-experimental/core-protocol";

export interface DutyDeps {
  readonly clock: Clock;
  readonly setTimer: Schedule;
  readonly node: DutyNode;
  readonly state: (runId: RunId) => Promise<RunState>;
  // A run a timed input was pushed to, which may have nobody driving it.
  readonly woke: (runId: RunId) => void;
  // A wakeup runs after the cycle that set it has returned, so its error has
  // no caller to reach; it stops the runtime instead.
  readonly fail: (error: unknown) => void;
}

// A local node's duties: after each cycle, serve
// what the run's state owes by this node's clock, pushing each timed input
// once its time has passed, and keep one wakeup per run for the earliest
// still to come.
export class Timers {
  private readonly wakeups = new Map<RunId, () => void>();
  private stopped = false;

  constructor(private readonly deps: DutyDeps) {}

  // Whether a timed input of the run is still to come: such a run is not
  // waiting on a caller.
  pending(runId: RunId): boolean {
    return this.wakeups.has(runId);
  }

  // The run's wakeup is replaced only after the due inputs are pushed, so
  // `pending` never reads false while one is still on its way.
  async serve(runId: RunId, state: RunState): Promise<void> {
    if (this.stopped) return;
    const now = this.deps.clock();
    const owed = await serveDuties(state, this.deps.node, undefined, now);
    const timed = owed.push.flatMap(({ runId: to, notBefore }) =>
      to === runId && notBefore !== undefined ? [Date.parse(notBefore)] : [],
    );
    if (timed.some((ms) => ms <= now.getTime())) this.deps.woke(runId);
    this.wakeups.get(runId)?.();
    this.wakeups.delete(runId);
    const ahead = timed.filter((ms) => ms > now.getTime());
    if (ahead.length === 0 || this.stopped) return;
    const wake = (): void => {
      this.deps
        .state(runId)
        .then((later) => this.serve(runId, later))
        .catch(this.deps.fail);
    };
    const delay = Math.min(...ahead) - now.getTime();
    this.wakeups.set(runId, this.deps.setTimer(wake, delay));
  }

  stop(): void {
    this.stopped = true;
    for (const cancel of this.wakeups.values()) cancel();
    this.wakeups.clear();
  }
}
