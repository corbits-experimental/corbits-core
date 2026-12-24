import { childTrigger } from "../internal/shapes/child-link.ts";
import type { RunId } from "../index.ts";
import { runState, type NodeDuties, type RunState } from "../index.ts";
import { childEnded } from "../internal/node/child.ts";
import { nodeDuties } from "../internal/node/node.ts";
import { log } from "./transitions.ts";

// A parent and the child it spawned, as the duty tests build them.

export const parentId = "parent";
export const childId = "child";
const stepId = "s";
const input = { ref: "text:in" };

const MANUAL = { type: "manual", payload: null };

// A run's state from (kind, data) pairs, each a well-formed next event.
export const run = (runId: RunId, ...events: [string, unknown][]): RunState =>
  runState.fold(log(runId, ...events));

export const started = (
  trigger: unknown = MANUAL,
  directorRef = "p",
): [string, unknown] =>
  ["run.started", { directorRef, trigger }] as [string, unknown];
export const spawned: [string, unknown] = [
  "child.spawned",
  { stepId, childRunId: childId, directorRef: "child-director", input },
];
export const parentEnded: [string, unknown] = ["run.cancelled", {}];
export const childRun = (...events: [string, unknown][]): RunState =>
  run(
    childId,
    started(childTrigger(parentId, stepId, input), "child-director"),
    ...events,
  );
export const end = childEnded(childId, {
  status: "completed",
  output: { ref: "text:out" },
});

export function duties(parent: RunState, child?: RunState): NodeDuties {
  return nodeDuties(parent, (runId) => (runId === childId ? child : undefined));
}
