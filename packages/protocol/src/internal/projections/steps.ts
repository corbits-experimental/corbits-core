import type { StepId, TimerId } from "../shapes/ids.ts";
import type { Failure } from "../shapes/misc.ts";
import { keyed, type Cell, type Reducer, type Writable } from "./projection.ts";

// `scheduled` waits on a retry timer; `pending` means that timer fired and
// the next attempt may start. `skipped` never started and never will, so
// its attempt is 0.
export type StepPhase =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "routed"
  | "scheduled"
  | "cancelled"
  | "skipped";

export interface StepView {
  readonly stepId: StepId;
  readonly phase: StepPhase;
  readonly attempt: number;
  readonly timerId?: TimerId;
  readonly input?: { ref: string };
  readonly output?: { ref: string };
  // The input it took, when it completed by taking one.
  readonly inputId?: string;
  readonly error?: Failure;
  readonly routedTo?: StepId;
  // The step that left a skipped step nothing to run on, or that won the
  // race a cancelled one lost.
  readonly by?: StepId;
  // The seq of the event that settled it, so the order in which steps
  // settled is read from the state; absent until it has.
  readonly settledSeq?: number;
}

export type StepsView = Readonly<Record<StepId, StepView>>;

const SETTLED: ReadonlySet<StepPhase> = new Set([
  "completed",
  "failed",
  "routed",
  "cancelled",
  "skipped",
]);

export function isSettledPhase(phase: StepPhase): boolean {
  return SETTLED.has(phase);
}

type Steps = Cell<StepsView, Writable<StepsView>>;

// The input ref is set once by `step.started` and survives every later
// phase, so a workflow can resolve `steps.<id>.input` after completion.
function put(cell: Steps, step: StepView): void {
  const input = cell.view[step.stepId]?.input;
  cell.edit()[step.stepId] = input && !step.input ? { ...step, input } : step;
}

function fireTimer(cell: Steps, timerId: TimerId): void {
  for (const step of Object.values(cell.view)) {
    if (step.phase !== "scheduled" || step.timerId !== timerId) continue;
    put(cell, {
      stepId: step.stepId,
      phase: "pending",
      attempt: step.attempt,
      ...(step.error ? { error: step.error } : {}),
    });
  }
}

function putFailed(
  cell: Steps,
  data: { stepId: StepId; attempt: number; error: Failure; routedTo?: StepId },
  settledSeq: number,
): void {
  const { stepId, attempt, error, routedTo } = data;
  put(cell, {
    stepId,
    phase: routedTo === undefined ? "failed" : "routed",
    attempt,
    error,
    ...(routedTo === undefined ? {} : { routedTo }),
    settledSeq,
  });
}

export const steps: Reducer<StepsView, Writable<StepsView>> = {
  init: keyed,
  copy: keyed,
  step: (cell, event) => {
    const settledSeq = event.seq;
    switch (event.kind) {
      case "step.started": {
        const { stepId, attempt, input } = event.data;
        put(cell, { stepId, phase: "running", attempt, input });
        break;
      }
      case "step.completed":
        put(cell, { ...event.data, phase: "completed", settledSeq });
        break;
      case "step.skipped":
        put(cell, { ...event.data, phase: "skipped", attempt: 0, settledSeq });
        break;
      case "step.failed":
        putFailed(cell, event.data, settledSeq);
        break;
      case "step.attemptScheduled": {
        const { stepId, nextAttempt, timerId } = event.data;
        const error = cell.view[stepId]?.error;
        put(cell, {
          stepId,
          phase: "scheduled",
          attempt: nextAttempt,
          timerId,
          ...(error ? { error } : {}),
        });
        break;
      }
      case "input.timer":
        fireTimer(cell, event.data.timerId);
        break;
      case "cancel.propagated": {
        const step = cell.view[event.data.stepId];
        if (!step || isSettledPhase(step.phase)) return;
        const { by } = event.data;
        put(cell, {
          stepId: step.stepId,
          phase: "cancelled",
          attempt: step.attempt,
          ...(by === undefined ? {} : { by }),
          settledSeq,
        });
        break;
      }
    }
  },
};
