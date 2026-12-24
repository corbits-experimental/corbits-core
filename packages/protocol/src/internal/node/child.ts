import { type } from "arktype";
import type { ChildEnd, ChildStatus, NewInput } from "../events/inputs.ts";
import type { NewInput as AnyNewInput } from "../events/schema.ts";
import { fnv1a64 } from "../shapes/hash.ts";
import { NODE_IDS, RunId, StepId } from "../shapes/ids.ts";
import { classifyKind } from "../events/kinds.ts";
import type { ChildView } from "../projections/children.ts";
import type { RunState } from "../projections/run-state.ts";
import { treeUsage } from "../projections/readers.ts";

// The parent-child contract: what a node starts a child
// with and what it pushes to either side. Built here so a node and a
// director cannot disagree on the shape.

// The trigger type a node starts a child with, and only it (§3.1).
export const PARENT_TRIGGER = "parent";

const ChildTriggerSchema = type({
  type: `'${PARENT_TRIGGER}'`,
  payload: {
    parentRunId: RunId,
    "stepId?": StepId,
    input: { ref: "string" },
  },
});
export type ChildTrigger = typeof ChildTriggerSchema.infer;

export function childTrigger(
  parentRunId: RunId,
  stepId: StepId | undefined,
  input: { ref: string },
): ChildTrigger {
  const payload =
    stepId === undefined
      ? { parentRunId, input }
      : { parentRunId, stepId, input };
  return { type: PARENT_TRIGGER, payload };
}

// The link a child's trigger carries; undefined for any trigger a node did
// not start a child with.
export function childLink(
  trigger: unknown,
): ChildTrigger["payload"] | undefined {
  const parsed = ChildTriggerSchema(trigger);
  return parsed instanceof type.errors ? undefined : parsed.payload;
}

// The link a child run was started with, read from its `run.started`
// trigger; undefined for a run no parent started.
export function parentOf(state: RunState): ChildTrigger["payload"] | undefined {
  return childLink(state.status.trigger);
}

// How a child whose state is `state` ended, once it has: its status, its
// `output` and `error` where it has them, and what its tree spent when it
// spent anything.
export function endOf(state: RunState): ChildEnd {
  const status = state.status.status as ChildStatus;
  const { output, error } = state.status;
  const usage = treeUsage(state);
  return {
    status,
    ...(output === undefined ? {} : { output }),
    ...(error === undefined ? {} : { error }),
    ...(usage.length === 0 ? {} : { usage }),
  };
}

// What a node pushes to a parent when its child ends. The input id is fixed
// by the child, so a re-pushed end is appended once; it is a hash of the
// child id, not the id itself, so it stays inside the id character set
// however long the child id is.
export function childEnded(
  childRunId: RunId,
  end: ChildEnd,
): NewInput<"input.childEnded"> {
  const inputId = `${NODE_IDS}child-${fnv1a64(childRunId)}`;
  return { kind: "input.childEnded", data: { inputId, childRunId, end } };
}

// What a node pushes to a child whose parent appended
// `child.cancelRequested`. A run has one parent, so one fixed id serves
// every child and a repeat is appended once; it embeds no run id, which
// could carry it past the id length.
const CHILD_CANCEL = `${NODE_IDS}cancel`;

export function childCancel(parentRunId: RunId): NewInput<"input.cancel"> {
  return {
    kind: "input.cancel",
    data: {
      inputId: CHILD_CANCEL,
      reason: `parent ${parentRunId} cancelled`,
      origin: "parent",
    },
  };
}

// The input a parent asked for in place of the cancel, where the child's
// director declares the module it is of: only that module knows what to do
// with it. Its id is as fixed as the cancel's, in the module's own part.
export function childInput(
  { cancelInput }: ChildView,
  child: RunState,
): AnyNewInput | undefined {
  if (cancelInput === undefined) return undefined;
  const { kind, data } = cancelInput;
  const of = classifyKind(kind);
  if (of.type !== "module") return undefined;
  const { module } = of;
  if (!child.status.modules?.some((m) => m.name === module)) return undefined;
  const inputId = `${module}:${CHILD_CANCEL}`;
  return { kind, data: { inputId, data } } as AnyNewInput;
}
