import type { TimerId } from "../shapes/ids.ts";
import { list, type Reducer } from "./projection.ts";

export interface TimerView {
  readonly timerId: TimerId;
  readonly at: string;
  readonly fired: boolean;
}
export type TimersView = readonly TimerView[];

// Timers live in the log, so a node reads what to fire
// here. A fired timer stays listed, marked, so a director can tell "fired"
// from "never set"; a cleared one leaves.
export const timers: Reducer<TimersView, TimerView[]> = {
  init: () => [],
  copy: list,
  step: (cell, event) => {
    switch (event.kind) {
      case "timer.set": {
        const { timerId, at } = event.data;
        const view = cell.edit();
        const index = view.findIndex((timer) => timer.timerId === timerId);
        if (index !== -1) view.splice(index, 1);
        view.push({ timerId, at, fired: false });
        break;
      }
      case "timer.cleared": {
        const { timerId } = event.data;
        const index = cell.view.findIndex((t) => t.timerId === timerId);
        if (index !== -1) cell.edit().splice(index, 1);
        break;
      }
      case "input.timer": {
        const { timerId } = event.data;
        const index = cell.view.findIndex(
          (t) => t.timerId === timerId && !t.fired,
        );
        const timer = cell.view[index];
        if (timer !== undefined) cell.edit()[index] = { ...timer, fired: true };
        break;
      }
    }
  },
};
