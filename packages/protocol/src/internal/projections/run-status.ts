import type { EventId, Name, RunId } from "../ids.ts";
import type { Failure, Labels } from "../shapes/misc.ts";
import type { InputData } from "../events/inputs.ts";
import type { DecisionData, DecisionEvent } from "../events/decisions.ts";
import type { ModuleRef } from "../modules/names.ts";
import { shallow, type Reducer, type Writable } from "./projection.ts";

export type RunStatus =
  "pending" | "running" | "completed" | "failed" | "cancelled";

// `pending` is the view of an empty log. `startedId` is the `run.started`
// event id, the causationId of the `started` decision. `cancelRequested` is
// kept because cancellation wins over completion and failure once it is
// asked for. `openGates` counts the gates open now, so a list of runs says
// which wait on a person without folding their gates.
export interface RunStatusView {
  readonly status: RunStatus;
  readonly openGates: number;
  readonly runId?: RunId;
  readonly startedId?: EventId;
  readonly directorRef?: Name;
  // The hash of the director now deciding, as the latest
  // `director.resolved` records it, and the one `run.started` asked for.
  // The run is under the first, or before it the second.
  readonly directorHash?: string;
  readonly startHash?: string;
  // The pool `run.started` names: where the run runs.
  readonly pool?: Name;
  // How long after `startedAt` the node fails the run if no executor has
  // appended to it.
  readonly scheduleToStartMs?: number;
  // The modules the latest `director.resolved` declares, when it declares
  // any.
  readonly modules?: readonly ModuleRef[];
  readonly trigger?: DecisionData<"run.started">["trigger"];
  // Who asked for the run and what it is for, as `run.started` says.
  readonly principal?: string;
  readonly labels?: Labels;
  readonly startedAt?: string;
  readonly endedAt?: string;
  // When every value of the run was erased: the latest
  // `values.erased` that names no values.
  readonly erased?: string;
  readonly output?: { ref: string };
  readonly error?: Failure;
  readonly cancelRequested?: Omit<
    InputData<"input.cancel">,
    "inputId" | "sigs"
  >;
}

// The director now deciding, and the modules it declares.
function resolved(
  view: Writable<RunStatusView>,
  data: DecisionData<"director.resolved">,
): void {
  view.directorHash = data.directorHash;
  const { modules } = data;
  if (modules && modules.length > 0) view.modules = modules;
  else delete view.modules;
}

function started(event: DecisionEvent<"run.started">): RunStatusView {
  const { directorRef, trigger, principal, labels, directorHash, pool } =
    event.data;
  const { scheduleToStartMs } = event.data;
  return {
    status: "running",
    openGates: 0,
    runId: event.runId,
    startedId: event.id,
    directorRef,
    trigger,
    startedAt: event.at,
    ...(directorHash === undefined ? {} : { startHash: directorHash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    ...(principal === undefined ? {} : { principal }),
    ...(labels === undefined ? {} : { labels }),
  };
}

export const runStatus: Reducer<RunStatusView, Writable<RunStatusView>> = {
  init: () => ({ status: "pending", openGates: 0 }),
  copy: shallow,
  step: (cell, event) => {
    switch (event.kind) {
      case "run.started":
        cell.set(started(event));
        break;
      case "director.resolved":
        resolved(cell.edit(), event.data);
        break;
      case "gate.opened":
        cell.edit().openGates += 1;
        break;
      case "gate.cleared":
        cell.edit().openGates -= 1;
        break;
      case "run.completed": {
        const view = cell.edit();
        view.status = "completed";
        view.endedAt = event.at;
        if (event.data.output) view.output = event.data.output;
        break;
      }
      case "run.failed": {
        const view = cell.edit();
        view.status = "failed";
        view.endedAt = event.at;
        view.error = event.data.error;
        break;
      }
      case "run.cancelled": {
        const view = cell.edit();
        view.status = "cancelled";
        view.endedAt = event.at;
        break;
      }
      case "values.erased":
        if (event.data.values === undefined) cell.edit().erased = event.at;
        break;
      case "input.cancel": {
        if (cell.view.status !== "running" || cell.view.cancelRequested) return;
        // A view never carries signatures: a reader checks them in the log.
        const { inputId: _inputId, sigs: _sigs, ...requested } = event.data;
        cell.edit().cancelRequested = requested;
        break;
      }
    }
  },
};
