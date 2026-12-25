import type { DecisionEvent } from "../events/decisions.ts";
import type { RunState } from "../projections/run-state.ts";
import { isSettledPhase } from "../projections/steps.ts";
import { OK, reject, type Verdict } from "./transition-result.ts";

// The rules on what a run's decisions may do to its steps.

export function checkStart(
  state: RunState,
  event: DecisionEvent<"step.started">,
): Verdict {
  const step = state.steps[event.data.stepId];
  // Attempts are counted from the log: a later one comes only through
  // step.attemptScheduled, so a step's first start is its first attempt.
  if (!step) {
    return event.data.attempt === 1
      ? OK
      : reject(
          "start-first-attempt",
          `step ${event.data.stepId} has not started: its first attempt is 1`,
        );
  }
  // A retry re-enters through step.attemptScheduled and its timer, so a
  // second start needs the fired timer and the scheduled attempt.
  if (step.phase !== "pending") {
    return reject("start-from-pending", `step ${step.stepId} is ${step.phase}`);
  }
  return event.data.attempt === step.attempt
    ? OK
    : reject(
        "start-scheduled-attempt",
        `step ${step.stepId} is scheduled for attempt ${String(step.attempt)}`,
      );
}

export function checkSettle(
  state: RunState,
  event: DecisionEvent<"step.completed" | "step.failed">,
): Verdict {
  const step = state.steps[event.data.stepId];
  if (!step) {
    return reject("settle-known-step", `unknown step ${event.data.stepId}`);
  }
  if (step.phase !== "running") {
    return reject(
      "settle-running",
      `${event.kind} for step in phase ${step.phase}`,
    );
  }
  if (event.data.attempt !== step.attempt) {
    return reject(
      "settle-attempt",
      `step ${step.stepId} is on attempt ${String(step.attempt)}`,
    );
  }
  const took = "inputId" in event.data ? event.data.inputId : undefined;
  return took === undefined ? OK : checkTaken(state, step.stepId, took);
}

// A step takes an input the log holds, and no other step has taken it.
function checkTaken(state: RunState, stepId: string, inputId: string): Verdict {
  if (!state.inputIds.has(inputId)) {
    return reject(
      "taken-input-held",
      `step ${stepId} took no input ${inputId}`,
    );
  }
  const other = Object.values(state.steps).find((s) => s.inputId === inputId);
  return other === undefined
    ? OK
    : reject(
        "taken-input-free",
        `input ${inputId} was taken by step ${other.stepId}`,
      );
}

export function checkRetry(
  state: RunState,
  event: DecisionEvent<"step.attemptScheduled">,
): Verdict {
  const { stepId, nextAttempt, timerId } = event.data;
  const step = state.steps[stepId];
  if (!step) return reject("retry-known-step", `unknown step ${stepId}`);
  // Only a failure is retry-eligible; completed, routed and cancelled steps
  // must not be resurrected by a stray retry.
  if (isSettledPhase(step.phase) && step.phase !== "failed") {
    return reject(
      "retry-unsettled-or-failed",
      `cannot retry step ${stepId} from ${step.phase}`,
    );
  }
  if (nextAttempt <= step.attempt) {
    return reject(
      "retry-later-attempt",
      `attempt ${String(nextAttempt)} does not follow ${String(step.attempt)}`,
    );
  }
  return state.timers.some((t) => t.timerId === timerId && !t.fired)
    ? OK
    : reject("retry-timer-set", `timer ${timerId} is not set or has fired`);
}

// What a skip may name as its `by`: a settled step that gave the skipped
// step nothing to run on (skipped, or routed its failure elsewhere), one
// that routes its failure to it and completed instead, or a racer that
// settled, either way, before this one started.
const SKIPPED_BY: ReadonlySet<string> = new Set([
  "skipped",
  "routed",
  "completed",
  "failed",
]);

// Only a step the log holds nothing of is skipped, and a skip that names
// the step it follows (`by`) follows that step's settling.
export function checkSkip(
  state: RunState,
  event: DecisionEvent<"step.skipped">,
): Verdict {
  const { stepId, by } = event.data;
  const step = state.steps[stepId];
  if (step) {
    return reject(
      "skip-unseen",
      `cannot skip step ${stepId}: it is ${step.phase}`,
    );
  }
  if (by === undefined) return OK;
  const phase = state.steps[by]?.phase;
  if (phase !== undefined && SKIPPED_BY.has(phase)) return OK;
  return reject(
    "skip-by-settled",
    `step ${stepId} is skipped by ${by}, which is ${phase ?? "not in the log"}`,
  );
}

// A step stopped is one the log holds that has not settled; one stopped
// `by` another lost to it, so the other has settled, either way: it won the
// race both were in.
export function checkStopped(
  state: RunState,
  event: DecisionEvent<"cancel.propagated">,
): Verdict {
  const { stepId, by } = event.data;
  const step = state.steps[stepId];
  if (!step || isSettledPhase(step.phase)) {
    const phase = step?.phase ?? "not in the log";
    return reject(
      "stop-live-step",
      `cannot stop step ${stepId}: it is ${phase}`,
    );
  }
  if (by === undefined) return OK;
  const phase = state.steps[by]?.phase;
  return phase === "completed" || phase === "failed"
    ? OK
    : reject(
        "stop-by-settled",
        `step ${stepId} is stopped by ${by}, which is ${phase ?? "not in the log"}`,
      );
}
