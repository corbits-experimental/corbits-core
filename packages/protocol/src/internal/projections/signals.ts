import type { DecisionData } from "../events/decisions.ts";
import type { InputData } from "../events/inputs.ts";
import type { SignalId } from "../shapes/ids.ts";
import { keyed, type Cell, type Reducer } from "./projection.ts";

export type AwaitedSignal = DecisionData<"signal.awaited">;
export type ReceivedSignal = Omit<
  InputData<"input.signal">,
  "inputId" | "sigs"
>;

export interface SignalsView {
  readonly awaited: readonly AwaitedSignal[];
  readonly unmatched: readonly ReceivedSignal[];
  // Delivery is at least once; a repeated signal id is a no-op for the run.
  readonly observed: Readonly<Record<SignalId, true>>;
}

// Pairing is single-consumer, as upstream: a correlated signal pairs only
// with an await holding the same correlation id and name; an uncorrelated
// one pairs, first in first out, with an await by name that has no
// correlation id. Whatever does not pair waits in `unmatched` for the next
// matching await.
function pairs(
  awaited: AwaitedSignal,
  signal: Pick<ReceivedSignal, "signalName" | "correlationId">,
): boolean {
  return (
    awaited.signalName === signal.signalName &&
    awaited.correlationId === signal.correlationId
  );
}

export interface SignalsDraft {
  awaited: AwaitedSignal[];
  unmatched: ReceivedSignal[];
  observed: Record<SignalId, true>;
}

type Signals = Cell<SignalsView, SignalsDraft>;

function receive(cell: Signals, input: InputData<"input.signal">): void {
  if (cell.view.observed[input.signalId]) return;
  const { inputId: _inputId, sigs: _sigs, ...signal } = input;
  const view = cell.edit();
  view.observed[signal.signalId] = true;
  const index = view.awaited.findIndex((awaited) => pairs(awaited, signal));
  if (index !== -1) {
    view.awaited.splice(index, 1);
    return;
  }
  // A correlation id held by an await under another name is a misaddressed
  // delivery: deduped, never queued.
  const heldElsewhere =
    signal.correlationId !== undefined &&
    view.awaited.some((a) => a.correlationId === signal.correlationId);
  if (!heldElsewhere) view.unmatched.push(signal);
}

function awaitSignal(cell: Signals, awaited: AwaitedSignal): void {
  const view = cell.edit();
  const index = view.unmatched.findIndex((signal) => pairs(awaited, signal));
  if (index === -1) view.awaited.push(awaited);
  else view.unmatched.splice(index, 1);
}

export function findAwait(
  view: SignalsView,
  abandoned: DecisionData<"signal.abandoned">,
): number {
  return view.awaited.findIndex(
    (awaited) =>
      awaited.stepId === abandoned.stepId &&
      awaited.signalName === abandoned.signalName &&
      awaited.correlationId === abandoned.correlationId,
  );
}

export const signals: Reducer<SignalsView, SignalsDraft> = {
  init: () => ({ awaited: [], unmatched: [], observed: keyed() }),
  copy: (view) => ({
    awaited: [...view.awaited],
    unmatched: [...view.unmatched],
    observed: keyed(view.observed),
  }),
  step: (cell, event) => {
    switch (event.kind) {
      case "signal.awaited":
        awaitSignal(cell, event.data);
        break;
      case "input.signal":
        receive(cell, event.data);
        break;
      case "signal.abandoned": {
        // A signal that arrived first already retired the await.
        const index = findAwait(cell.view, event.data);
        if (index !== -1) cell.edit().awaited.splice(index, 1);
        break;
      }
    }
  },
};
