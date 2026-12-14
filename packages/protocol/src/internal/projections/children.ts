import type { ChildStatus } from "../events/inputs.ts";
import type { Name, RunId, StepId } from "../ids.ts";
import type { SourceUsage } from "../shapes/inference.ts";
import type { Failure } from "../shapes/misc.ts";
import { shallow, type Reducer, type Writable } from "./projection.ts";

export interface ChildView {
  readonly childRunId: RunId;
  readonly directorRef: Name;
  readonly directorHash?: string;
  readonly pool?: Name;
  readonly scheduleToStartMs?: number;
  readonly stepId?: StepId;
  readonly input: { ref: string };
  readonly cancelRequested: boolean;
  readonly status?: ChildStatus;
  readonly output?: { ref: string };
  readonly error?: Failure;
  readonly usage?: readonly SourceUsage[];
  // The seq of its `child.spawned`: the view is keyed, and keys carry no
  // order, so a reader that wants the children in the order spawned sorts
  // by this (`spawnOrder`).
  readonly spawnedSeq: number;
}

export type ChildrenView = Readonly<Record<RunId, ChildView>>;

export const children: Reducer<ChildrenView, Writable<ChildrenView>> = {
  init: () => ({}),
  copy: shallow,
  step: (cell, event) => {
    switch (event.kind) {
      case "child.spawned":
        cell.edit()[event.data.childRunId] = {
          ...event.data,
          cancelRequested: false,
          spawnedSeq: event.seq,
        };
        break;
      case "child.cancelRequested": {
        const child = cell.view[event.data.childRunId];
        if (!child || child.cancelRequested) return;
        cell.edit()[child.childRunId] = { ...child, cancelRequested: true };
        break;
      }
      case "input.childEnded": {
        const child = cell.view[event.data.childRunId];
        if (!child) return;
        const { status, output, error, usage } = event.data.end;
        cell.edit()[child.childRunId] = {
          ...child,
          status,
          ...(output ? { output } : {}),
          ...(error ? { error } : {}),
          ...(usage ? { usage } : {}),
        };
        break;
      }
    }
  },
};
