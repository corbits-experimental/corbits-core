import type { EventId, Name, RunId } from "../shapes/ids.ts";
import type { Failure, Labels } from "../shapes/misc.ts";
import type { InputData } from "../events/inputs.ts";
import type { DecisionData, DecisionEvent } from "../events/decisions.ts";
import type { ModuleRef } from "../shapes/module-names.ts";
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
  // The hash recorded before `directorHash`, where it was another.
  readonly previousHash?: string;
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

// Kept under a symbol, since it is no part of the state every language
// answers alike.
const REPLACED = Symbol("replaced");

// The last `director.resolved` of a run that put another hash in the place of
// `from`: its seq, and how many of the log's have, this one among them. A
// director asked at that very head has just taken the run over.
export interface Replaced {
  readonly from: string;
  readonly seq: number;
  readonly times: number;
}

type Kept = Writable<RunStatusView> & { [REPLACED]?: Replaced };

// What a director sees of a run that comes from another version; undefined
// for one that only ever had one.
export function replacedHash(state: {
  readonly status: RunStatusView;
}): Replaced | undefined {
  return (state.status as Kept)[REPLACED];
}

// The director now deciding, and the modules it declares.
function resolved(
  view: Kept,
  { seq, data }: DecisionEvent<"director.resolved">,
): void {
  const from = view.directorHash;
  if (from !== undefined && from !== data.directorHash) {
    const times = (view[REPLACED]?.times ?? 0) + 1;
    view[REPLACED] = { from, seq, times };
    view.previousHash = from;
  }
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
        resolved(cell.edit(), event);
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
