import type { NewInput as KernelInput } from "../events/inputs.ts";
import type { NewInput } from "../events/schema.ts";
import { NODE_IDS, type TimerId } from "../shapes/ids.ts";
import type { RunState } from "../projections/run-state.ts";
import { isTerminal } from "../projections/terminal.ts";

// The input a node pushes to fire timer `timerId`. Its input id is fixed by
// the timer id, in the nodes' partition, so a timer fires at most once
// however often it is pushed.
export function timerInput(timerId: TimerId): KernelInput<"input.timer"> {
  return {
    kind: "input.timer",
    data: { inputId: `${NODE_IDS}timer-${timerId}`, timerId },
  };
}

// Whether a pulled input is a firing the run no longer waits on: its timer
// was cleared or never set, or the run has ended. The node queued it before
// the run let go of the timer, so it records nothing: an executor acks it
// unrecorded, as it does a redelivery (§3.2).
export function isStaleFiring(state: RunState, input: NewInput): boolean {
  if (input.kind !== "input.timer") return false;
  if (isTerminal(state)) return true;
  const { timerId } = input.data;
  return !state.timers.some((t) => t.timerId === timerId && !t.fired);
}

// Whether a pulled input leaves no record: a redelivery of one the log
// holds, or a firing the run no longer waits on. An executor acks it
// unrecorded, and so does a node settling the run (§3.1).
export function isUnrecorded(state: RunState, input: NewInput): boolean {
  return state.inputIds.has(input.data.inputId) || isStaleFiring(state, input);
}
