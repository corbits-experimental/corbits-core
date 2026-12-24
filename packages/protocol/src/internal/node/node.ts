import { filledLog } from "../blobs/filled-log.ts";
import type { Name, RunId } from "../shapes/ids.ts";
import {
  childCancel,
  childEnded,
  childInput,
  childTrigger,
  endOf,
  parentOf,
} from "./child.ts";
import { readState } from "./read-state.ts";
import { spawnOrder } from "../projections/readers.ts";
import { startRun, type StartDuty, type StartNode } from "./start.ts";
import type { RunState } from "../projections/run-state.ts";
import { RunClosedError } from "../ports/run-closed.ts";
import { isTerminal } from "../projections/terminal.ts";
import {
  handOffInput,
  messagesBetween,
  pushPlan,
  takenBack,
  timedDuties,
  type NodeDuties,
  type PushDuty,
} from "./duty.ts";

type ChildView = RunState["children"][RunId];

// A spawned child's start: on whose behalf and for what its parent runs
//, under the version of its director the parent carries,
// in the pool its `child.spawned` names and never the parent's, bounded as
// it says.
function childStart(parent: RunState, child: ChildView): StartDuty {
  const { childRunId, directorRef, directorHash, pool, stepId, input } = child;
  const { scheduleToStartMs } = child;
  const { runId = "", principal, labels } = parent.status;
  return {
    runId: childRunId,
    directorRef,
    trigger: childTrigger(runId, stepId, input),
    ...(directorHash === undefined ? {} : { directorHash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    ...(principal === undefined ? {} : { principal }),
    ...(labels === undefined ? {} : { labels }),
  };
}

function childDuties(
  parent: RunState,
  parentRunId: RunId,
  child: ChildView,
  state: RunState | undefined,
  duties: NodeDuties,
): void {
  const ended = isTerminal(parent);
  const { childRunId } = child;
  if (state === undefined || state.head === 0) {
    // A child of a run that has ended is not worth starting just to cancel.
    if (ended) return;
    duties.start.push(childStart(parent, child));
    return;
  }
  const link = parentOf(state);
  const spawn =
    link !== undefined &&
    link.stepId === child.stepId &&
    state.status.directorRef === child.directorRef;
  // The same spawn under another parent is the child of the run this one
  // was forked from (§3.1): it is that run's to hear from and to cancel.
  if (spawn && link.parentRunId !== parentRunId) return;
  if (!spawn) {
    // Another run already holds the id: reporting its end, or cancelling it,
    // would answer the wrong parent.
    throw new Error(
      `child run ${childRunId} of ${parentRunId} exists under another parent or director`,
    );
  }
  // Before the end, so a parent hears first what its child said.
  if (!ended) duties.push.push(...messagesBetween(parent, childRunId, state));
  if (isTerminal(state)) {
    const end = childEnded(childRunId, endOf(state));
    if (!ended && !parent.inputIds.has(end.data.inputId)) {
      duties.push.push({ runId: parentRunId, input: end });
    }
    return;
  }
  // No child outlives its parent: a live child is cancelled when its parent
  // asks, and when its parent ends, asked or not. A parent that goes on may
  // have asked for an input in the cancel's place.
  if (!child.cancelRequested && !ended) return;
  const asked = ended ? undefined : childInput(child, state);
  const input = asked ?? childCancel(parentRunId);
  if (!state.inputIds.has(input.data.inputId)) {
    duties.push.push({ runId: childRunId, input });
  }
}

// The children whose state `nodeDuties` reads, in the
// order spawned: every child listed without a status, which a live parent
// may start or hear from and an ended one owes a cancel. A node loads
// exactly these, and the run's parent, before calling `nodeDuties`.
export function childrenToLookUp(parent: RunState): RunId[] {
  if (parent.status.runId === undefined) return [];
  return spawnOrder(parent.children).flatMap((child) =>
    child.status === undefined ? [child.childRunId] : [],
  );
}

// Everything a run's state owes, read off its state and,
// through `lookup`, the state of each child `childrenToLookUp` names and of
// its parent: as a parent, start a spawned child, pass a cancel down,
// report a child's end up, cancel every live child once ended; as a child,
// the cancel its parent asked for or owes by ending while it is live, and
// its end once it has ended; its own timers, and once it has ended, the
// firings of the timers it left unfired taken back. `lookup` answers undefined, or a state with an empty log, for a
// run not yet started. Pure, so doing the duties twice is harmless and any
// node computes the same list (vectors: conformance/duties/node.jsonl).
export function nodeDuties(
  run: RunState,
  lookup: (runId: RunId) => RunState | undefined,
): NodeDuties {
  const duties: NodeDuties = { start: [], push: [], ack: [] };
  const runId = run.status.runId;
  if (runId === undefined) return duties;
  for (const childRunId of childrenToLookUp(run)) {
    const child = run.children[childRunId];
    if (child === undefined) continue;
    childDuties(run, runId, child, lookup(childRunId), duties);
  }
  const link = parentOf(run);
  const parent = link === undefined ? undefined : lookup(link.parentRunId);
  const view = parent?.children[runId];
  if (link !== undefined && parent !== undefined && view !== undefined) {
    childDuties(parent, link.parentRunId, view, run, duties);
  }
  duties.push.push(...timedDuties(run, runId));
  duties.ack.push(...takenBack(run, runId));
  return duties;
}

// What `serveDuties` needs of a node: what it starts runs with and the inbox
// it pushes to (an executor's options as they stand), and how it reads a
// run's state and starts a child when not `readState` and `startRun`.
export interface DutyNode extends StartNode {
  state?(runId: RunId, signal?: AbortSignal): Promise<RunState>;
  start?(duty: StartDuty, signal?: AbortSignal): Promise<unknown>;
}

// A run's state as the node reads it.
export const stateOf = (
  node: DutyNode,
  runId: RunId,
  signal?: AbortSignal,
): Promise<RunState> =>
  node.state?.(runId, signal) ??
  readState(
    filledLog(node.ports.logStore, node.ports.blobs),
    { runId },
    signal,
  );

// The bytes a pushed input names, copied into its run: nothing when the
// run's blob store closed, erased whole or deleted since the duty was read.
async function handedOff(
  node: DutyNode,
  duty: PushDuty,
  signal: AbortSignal | undefined,
): Promise<PushDuty["input"] | undefined> {
  try {
    return await handOffInput(node.ports.blobs, duty.runId, duty.input, signal);
  } catch (error) {
    if (error instanceof RunClosedError) return undefined;
    throw error;
  }
}

// One push of `pushPlan`'s, its `notBefore` already decided. Owed by a
// state read before the push, so the run may have ended and been erased
// or deleted since: its closed inbox or blob store then refuses the push,
// `run-closed`, and the duty is done.
async function push(
  node: DutyNode,
  duty: PushDuty,
  signal: AbortSignal | undefined,
): Promise<void> {
  const { runId, notBefore, replaces } = duty;
  const { inbox } = node.ports;
  const input = await handedOff(node, duty, signal);
  if (input === undefined) return;
  if (replaces) {
    await inbox.ack({ runId, inputIds: [input.data.inputId] }, signal);
  }
  const req = {
    runId,
    input,
    ...(notBefore === undefined ? {} : { notBefore }),
  };
  await inbox.push(req, signal);
}

// One after another, so a run reads the messages another sent it in the
// order sent, and a child's before its end.
async function pushAll(
  node: DutyNode,
  due: readonly PushDuty[],
  signal: AbortSignal | undefined,
): Promise<void> {
  let last = Promise.resolve();
  for (const duty of due) last = last.then(() => push(node, duty, signal));
  await last;
}

// Carries out what `run`'s state owes (`nodeDuties`), and then what each run
// it started owes, since a start is an append too. A node calls it after
// an append to the run and on every run it sweeps; the duties are
// idempotent, so calling it twice, or again after a crash, is harmless.
// Given `now`, a node of one process on its own clock,
// an input whose `notBefore` is after `now` is left for a later call, and
// one due is pushed as due. Resolves what the run owes, so such a node
// knows when to call again.
export async function serveDuties(
  run: RunState,
  node: DutyNode,
  signal?: AbortSignal,
  now?: Date,
): Promise<NodeDuties> {
  const parentRunId = parentOf(run)?.parentRunId;
  const ids = [
    ...childrenToLookUp(run),
    ...(parentRunId === undefined ? [] : [parentRunId]),
  ];
  const states = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await stateOf(node, id, signal)] as const),
    ),
  );
  const duties = nodeDuties(run, (id) => states.get(id));
  const due = pushPlan(duties.push, now?.getTime()).push;
  await Promise.all([
    ...duties.start.map(async (duty) => {
      await (node.start?.(duty, signal) ?? startRun(node, duty, signal));
      await serveDuties(
        await stateOf(node, duty.runId, signal),
        node,
        signal,
        now,
      );
    }),
    pushAll(node, due, signal),
    ...duties.ack.map(({ runId, inputId }) =>
      node.ports.inbox.ack({ runId, inputIds: [inputId] }, signal),
    ),
  ]);
  return duties;
}

// One gate open on a live run, as a node lists it across its runs: the
// gate, which is what a person may answer, with the run, the parent that
// started it if any and the director of the run that asks.
export type OpenGate = RunState["gates"][number] & {
  readonly runId: RunId;
  readonly parentRunId?: RunId;
  readonly directorRef: Name;
};

// The gate to answer: a row of `openGates`, or as much of one as names it.
export type GateRef = Pick<OpenGate, "runId" | "gateId">;

// Every gate open on the runs given, a child's beside its
// parent's, since a parent's own `gates` view holds only its own. Given a
// run's tree (`RunStates.tree`) they are the gates of that run; given the
// live runs, every gate a person may answer.
export function openGates(states: readonly RunState[]): OpenGate[] {
  return states.flatMap((state) => {
    const { runId, directorRef } = state.status;
    if (runId === undefined || directorRef === undefined) return [];
    if (isTerminal(state)) return [];
    const parentRunId = parentOf(state)?.parentRunId;
    return state.gates.map((gate) => ({
      ...gate,
      runId,
      ...(parentRunId === undefined ? {} : { parentRunId }),
      directorRef,
    }));
  });
}
