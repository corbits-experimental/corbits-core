import {
  isAnyIntent,
  isAnyOutcome,
  type AnyIntentEvent,
} from "../events/schema.ts";
import { list, type Reducer } from "./projection.ts";

// Every intent with no outcome, a module's as a kernel port's: the kernel
// pairs and recovers them by class.
export type InFlightView = readonly AnyIntentEvent[];

export const inFlight: Reducer<InFlightView, AnyIntentEvent[]> = {
  init: () => [],
  copy: list,
  step: (cell, event) => {
    if (isAnyIntent(event)) {
      cell.edit().push(event);
      return;
    }
    if (!isAnyOutcome(event)) return;
    const { intentId } = event.data;
    const index = cell.view.findIndex((i) => i.data.intentId === intentId);
    if (index !== -1) cell.edit().splice(index, 1);
  },
};
