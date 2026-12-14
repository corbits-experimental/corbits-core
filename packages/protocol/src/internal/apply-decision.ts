import { FORMAT } from "./events/envelope.ts";
import type { DecisionDraft, Event } from "./events/schema.ts";
import { carrySlots } from "./modules/slots.ts";
import { runState, type RunState } from "./projections/run-state.ts";

// Fixed rather than the clock so `decide` stays pure.
const EPOCH = "1970-01-01T00:00:00.000Z";

// Folds a draft as if it were appended next, so a director can see its own
// earlier decisions within one decide. The envelope is synthetic: the
// executor assigns the real one when it appends.
export function applyDecision(
  state: RunState,
  draft: DecisionDraft,
  at: string = EPOCH,
): RunState {
  const seq = state.head + 1;
  const event = {
    ...draft,
    v: FORMAT,
    runId: state.status.runId,
    seq,
    id: `draft-${String(seq)}`,
    at,
    actor: { executorId: "director", lease: 1 },
  } as Event;
  const { reduce } = runState;
  // A kernel decision changes no module's state, so what a fold with
  // modules held stays held.
  return carrySlots(state, reduce(state, event));
}
