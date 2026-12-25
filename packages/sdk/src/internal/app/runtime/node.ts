import { repeat, type Schedule } from "@corbits-experimental/core-adapter-kit";
import {
  childrenToLookUp,
  isSettled,
  isTerminal,
  parentOf,
  runReport,
  settleUnserved,
  type Clock,
  type DutyNode,
  type Failure,
  type Executor,
  type RunId,
  type RunResult,
  type RunState,
  type RunStates,
} from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { Timers } from "./timers.ts";
import type { Wakeups } from "./wakeups.ts";

// Why a run this runtime alone drives cannot move, reported rather than
// left looking as if it ran: its log or its director's modules are of a
// version this runtime does not read, or it is under a hash this runtime
// does not hold. Nothing was written to it.
function stuck(result: RunResult, state: RunState): Failure | undefined {
  if (result.status === "refused") return result.refusal;
  if (result.status !== "unresolved") return undefined;
  const {
    runId = "",
    directorRef = "",
    directorHash,
    startHash,
  } = state.status;
  const hash = String(directorHash ?? startHash);
  const message = `run ${runId} is under ${directorRef} at ${hash}, which this runtime does not hold: give that version in previous`;
  return { code: "unresolved", message };
}

// How long a driver backs off when another executor holds the run's lease.
const BUSY_MS = 20;

// The end the node gives a run whose work waited out its bound owes its
// duties when the cycle after it serves them, as any end's are.
const noDuties = (): Promise<void> => Promise.resolve();

export interface NodeDeps {
  readonly executor: Executor;
  readonly states: RunStates;
  readonly wakeups: Wakeups;
  // Woken by every append to a run.
  readonly appends: Wakeups;
  // Its inbox wakes the run's driver on every push.
  readonly duties: DutyNode;
  readonly clock: Clock;
  readonly setTimer: Schedule;
}

// The local runtime as a node around one executor: drives runs until they settle, fires their timers and serves
// their duties, which starts each spawned child and reports each child's
// end to its parent.
export class LocalNode {
  private readonly active = new Map<RunId, Promise<RunState>>();
  private closed = false;
  private readonly stopping = new AbortController();
  private readonly timers: Timers;
  // Errors from work nobody awaits (a child's drive, a timer's wakeup); the
  // first one stops the node and `drive` raises it.
  private readonly failures: unknown[] = [];

  constructor(private readonly deps: NodeDeps) {
    this.timers = new Timers({
      clock: deps.clock,
      setTimer: deps.setTimer,
      node: deps.duties,
      state: deps.states.state,
      // A timer that fires while nobody drives its run (a gate's deadline,
      // once `run` has returned on the gate) drives it on, as a hub's
      // worker would take it up.
      woke: (runId) => {
        void this.onward(runId);
      },
      fail: (error) => {
        this.fail(error);
      },
    });
  }

  // Drives a run, and every child it spawns, until it has ended or waits on
  // something only a caller can send (the protocol's `isSettled`, even with
  // a timer armed), or has no input queued, no timer to fire and every child
  // it waits on settled too.
  async drive(runId: RunId): Promise<RunState> {
    const state = await this.driving(runId);
    const [failure] = this.failures;
    if (failure !== undefined) throw failure;
    return state;
  }

  // Aborted once the node stops.
  get stopped(): AbortSignal {
    return this.stopping.signal;
  }

  // Whether whoever has the node closed it; one that stopped on a failure is
  // not closed, and `drive` still raises that failure.
  get isClosed(): boolean {
    return this.closed;
  }

  close(): Promise<void> {
    this.closed = true;
    return this.stop();
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    this.timers.stop();
    await this.deps.executor.stop();
    await Promise.allSettled(this.active.values());
  }

  private fail(error: unknown): void {
    this.failures.push(error);
    this.stop().catch((stopped: unknown) => this.failures.push(stopped));
  }

  private driving(runId: RunId): Promise<RunState> {
    const running = this.active.get(runId);
    if (running) return running;
    const work = repeat(() => this.turn(runId)).finally(() =>
      this.active.delete(runId),
    );
    this.active.set(runId, work);
    return work;
  }

  // A drive nobody awaits: a child's, or a run a timer woke. It never
  // rejects: what it throws stops the node, and there is no state to give.
  private async aside(runId: RunId): Promise<RunState | undefined> {
    try {
      return await this.driving(runId);
    } catch (error) {
      this.fail(error);
      return undefined;
    }
  }

  // A run a timer woke, and each run above it that its end moves on: nobody
  // drives those either.
  private async onward(runId: RunId): Promise<void> {
    const state = await this.aside(runId);
    const parent = state && isTerminal(state) ? parentOf(state) : undefined;
    if (parent && !this.stopping.signal.aborted) {
      await this.onward(parent.parentRunId);
    }
  }

  // One executor cycle; undefined once the node is stopped.
  private async cycle(runId: RunId): Promise<RunResult | undefined> {
    const over = new AbortController();
    const beside = this.beside(
      runId,
      AbortSignal.any([over.signal, this.stopping.signal]),
    );
    try {
      return await this.deps.executor.run(runId);
    } catch (error) {
      if (this.stopping.signal.aborted) return undefined;
      throw error;
    } finally {
      over.abort();
      await beside;
    }
  }

  // The duties a run's appends create while a call of it is at work: a time
  // limit must be able to pass, and a child to start, before the call ends.
  private async beside(runId: RunId, over: AbortSignal): Promise<void> {
    const { appends, states } = this.deps;
    const look = async (): Promise<"continue" | undefined> => {
      if (over.aborted) return undefined;
      const seen = appends.count(runId);
      const state = await states.state(runId);
      if (over.aborted) return undefined;
      if (state.inFlight.length > 0) {
        await this.timers.serve(runId, state);
        for (const id of childrenToLookUp(state)) void this.aside(id);
      }
      if (appends.count(runId) === seen) await appends.wait(runId, over);
      return "continue";
    };
    try {
      await repeat(look);
    } catch (error) {
      this.fail(error);
    }
  }

  // One cycle and its aftermath: the state once the run has settled, or
  // "continue" while something may still move it. Driving a run is this
  // node's claim, so work of the run that waited out its bound before it was
  // driven ends it first; the duties that end owes are
  // served after the cycle, as any end's are.
  private async turn(runId: RunId): Promise<RunState | "continue"> {
    const { wakeups, states } = this.deps;
    const stop = this.stopping.signal;
    if (stop.aborted) return states.state(runId);
    await settleUnserved(
      this.deps.duties,
      await states.state(runId),
      undefined,
      noDuties,
    );
    const mark = wakeups.count(runId);
    const result = await this.cycle(runId);
    const state = await states.state(runId);
    if (result === undefined) return state;
    const refusal = stuck(result, state);
    if (refusal) throw new Failed(refusal);
    await this.timers.serve(runId, state);
    const children = childrenToLookUp(state).map((id) => this.aside(id));
    if (isTerminal(state)) {
      await Promise.all(children);
      return states.state(runId);
    }
    // Someone else holds the lease, or held it long enough to fence this
    // executor out: try again rather than wait for a push.
    if (result.status === "busy" || result.status === "lost") {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.deps.setTimer(resolve, BUSY_MS);
      await promise;
      return "continue";
    }
    // A child that ends pushes its signal here, which wakes this run; one
    // that settles still waiting leaves this run waiting on the same caller.
    if (children.length > 0 && wakeups.count(runId) === mark) {
      await Promise.race([wakeups.wait(runId, stop), Promise.all(children)]);
    }
    if (wakeups.count(runId) !== mark) return "continue";
    if (!this.timers.pending(runId)) return state;
    // A pending timer is work the node still owes, unless the run waits on a
    // caller too: then the timer stays armed and the caller is answered now.
    if (isSettled(runReport(state, await states.tree(state)))) return state;
    await wakeups.wait(runId, stop);
    return "continue";
  }
}
