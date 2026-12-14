import type { DecisionData } from "../events/decisions.ts";
import { list, type Reducer } from "./projection.ts";

export type GateView = DecisionData<"gate.opened"> & {
  readonly openedAt: string;
};
export type GatesView = readonly GateView[];

export const gates: Reducer<GatesView, GateView[]> = {
  init: () => [],
  copy: list,
  step: (cell, event) => {
    switch (event.kind) {
      case "gate.opened":
        cell.edit().push({ ...event.data, openedAt: event.at });
        break;
      case "gate.cleared": {
        const { gateId } = event.data;
        const index = cell.view.findIndex((gate) => gate.gateId === gateId);
        if (index !== -1) cell.edit().splice(index, 1);
        break;
      }
    }
  },
};
