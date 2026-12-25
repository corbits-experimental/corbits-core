import {
  parentOf,
  refValue,
  type RunState,
} from "@corbits-experimental/core-protocol";

const OPEN = new Set(["running", "scheduled", "pending"]);

// What a run is given: its trigger's payload, or, for a child, what its
// parent gave it and not the wrapper its node starts it with.
export function inputOf(state: RunState): unknown {
  const parent = parentOf(state);
  return parent ? refValue(parent.input) : state.status.trigger?.payload;
}

// Whether a step has started and not settled: it runs, or waits on a retry.
export const isOpen = (view?: { readonly phase: string }): boolean =>
  view !== undefined && OPEN.has(view.phase);
