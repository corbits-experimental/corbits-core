import { openGates, type OpenGate } from "./node.ts";
import { awaitsInput, MESSAGE_AWAITED } from "../events/kinds.ts";
import type { RunState } from "../projections/run-state.ts";
import type { RunStatus } from "../projections/run-status.ts";
import { lastReply, spawnOrder } from "../projections/readers.ts";
import { refValue } from "../shapes/refs.ts";
import type { DirectorAddress } from "./registry.ts";
import type { Failure } from "../shapes/misc.ts";

// What a run that has not ended waits on. `executor`: a
// run of its tree names a director no executor has lately said it serves,
// which only a hub, hearing from its workers, can tell. It is advice, shown
// and never acted on: what bounds a run nobody serves is its start's
// `scheduleToStartMs` (§3.1).
export type WaitingOn =
  "answer" | "input" | "signal" | "child" | "timer" | "message" | "executor";

// A run as a caller reads it once a node has driven it, or as the hub
// serves it: `S` is the state as the caller holds it, `ServedState` over
// HTTP.
export interface RunReport<S = RunState> {
  readonly runId: string;
  readonly status: RunStatus;
  // Read from its ref; undefined unless the run completed.
  readonly output: unknown;
  readonly error?: Failure | undefined;
  readonly reply?: string | undefined;
  // The gates open in the run's tree, its children's included.
  readonly gates: readonly OpenGate[];
  readonly waitingOn?: WaitingOn | undefined;
  // With `waitingOn: "executor"`, the addresses of the tree's runs no
  // executor serves: each ref, and its pool when the run names one.
  readonly unserved?: readonly DirectorAddress[];
  readonly state: S;
}

// What only a caller can send.
const CALLER: ReadonlySet<WaitingOn | undefined> = new Set([
  "answer",
  "input",
  "signal",
  "message",
]);

// What each child that has not ended waits on, as its own report would
// say, in the order spawned; undefined for a child the tree does not hold,
// or one still working.
function childWaits(
  state: RunState,
  tree: readonly RunState[],
): (WaitingOn | undefined)[] {
  return spawnOrder(state.children)
    .filter((child) => child.status === undefined)
    .map((child) => {
      const of = tree.find((run) => run.status.runId === child.childRunId);
      return of && waitingOn(of, tree, [], false);
    });
}

// `gates` are the whole tree's, so a child is asked with none. A child that
// still works is waited on before the run's own awaits; one that waits on a
// caller only after them.
function waitingOn(
  state: RunState,
  tree: readonly RunState[],
  gates: readonly OpenGate[],
  queued: boolean,
): WaitingOn | undefined {
  if (state.status.status !== "running" || queued) return undefined;
  if (gates.length > 0) return "answer";
  const children = childWaits(state, tree);
  if (children.some((on) => !CALLER.has(on))) return "child";
  const { awaited } = state.signals;
  if (awaited.some((a) => awaitsInput(a.signalName))) return "input";
  if (awaited.some((a) => a.signalName === MESSAGE_AWAITED)) return "message";
  if (awaited.length > 0) return "signal";
  if (children[0] !== undefined) return children[0];
  if (state.timers.some((timer) => !timer.fired)) return "timer";
  const working =
    state.inFlight.length > 0 || state.status.directorHash === undefined;
  return working ? undefined : "message";
}

// Whether a node's `run` returns with this report: the run is not running,
// or it waits on what only a caller can send (an answer, a module's input,
// a signal, a message), even while a timer of it is also pending, since a
// gate's or a receive's deadline must not hold back its answer. Waiting on
// an executor settles nothing: that is one hub process's advice. Every
// node's `run` stops on this, so they return alike.
export function isSettled(
  report: Pick<RunReport<unknown>, "status" | "waitingOn">,
): boolean {
  const { status, waitingOn: on } = report;
  return status !== "running" || CALLER.has(on);
}

// The report of a run, read off its state and its tree
// (`RunStates.tree`, the run itself when not given), so every node reports
// a run alike. `queued`: an input waits in the inbox for a run of the tree,
// which the run has yet to take, so it waits on nobody.
export function runReport(
  state: RunState,
  tree: readonly RunState[] = [state],
  queued = false,
): RunReport {
  const { runId, status, output, error } = state.status;
  const gates = openGates(tree);
  return {
    runId: runId ?? "",
    status,
    output: refValue(output),
    error,
    reply: lastReply(state),
    gates,
    waitingOn: waitingOn(state, tree, gates, queued),
    state,
  };
}
