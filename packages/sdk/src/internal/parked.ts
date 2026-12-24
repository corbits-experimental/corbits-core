import {
  replacedHash,
  type GateView,
  type RunState,
} from "@corbits-experimental/core-protocol";

// The gates a run is parked at when the code that has it does not fit its
// log: a workflow document's, a durable function's, or another director's.
// Each, and an agent, takes over a run that any other parked. That it is parked its gate's
// `parked` says; the id says only which gates are a workflow document's own.

export const WORKFLOW_GATE = "workflow-changed-";

export type ParkedGate = GateView & Required<Pick<GateView, "parked">>;

const isParked = (gate: GateView): gate is ParkedGate =>
  gate.parked !== undefined;

// The open gates that parked the run as the cause came, whoever opened them.
// `state` is what a decision is given, which already holds the hash it is
// made under: a gate is held against the one before that. One opened under
// yet another is left from before, and parks nothing.
export function parkedGates(state: RunState): ParkedGate[] {
  const { directorHash } = state.status;
  const replaced = replacedHash(state);
  const under = replaced?.seq === state.head ? replaced.from : directorHash;
  return state.gates
    .filter((gate) => isParked(gate))
    .filter(({ parked }) => parked.directorHash === under);
}
