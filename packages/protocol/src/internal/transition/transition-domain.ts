import type { DecisionEvent } from "../events/decisions.ts";
import type { Event } from "../events/schema.ts";
import type { RunState } from "../projections/run-state.ts";
import { findAwait } from "../projections/signals.ts";
import { isSettledPhase } from "../projections/steps.ts";
import { isPosition } from "../shapes/value-ref.ts";
import { timerInput } from "./timer.ts";
import { OK, reject, type Verdict } from "./transition-result.ts";

// The rules on what a run's decisions may do to its steps, timers, signals,
// gates, children and conversation.

function checkStart(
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

function checkSettle(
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

function checkRetry(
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
function checkSkip(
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
function checkStopped(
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

export function checkTimers(state: RunState, event: Event): Verdict {
  switch (event.kind) {
    case "timer.set": {
      // A timer's input id is fixed by its id, so a fired id cannot fire
      // again and is spent.
      const { timerId } = event.data;
      return state.inputIds.has(timerInput(timerId).data.inputId)
        ? reject("timer-set-unspent", `timer ${timerId} has already fired`)
        : OK;
    }
    case "timer.cleared":
      return state.timers.some((t) => t.timerId === event.data.timerId)
        ? OK
        : reject("timer-clear-set", `timer ${event.data.timerId} is not set`);
    default:
      return OK;
  }
}

export function checkSteps(state: RunState, event: Event): Verdict {
  switch (event.kind) {
    case "step.started":
      return checkStart(state, event);
    case "step.completed":
    case "step.failed":
      return checkSettle(state, event);
    case "step.attemptScheduled":
      return checkRetry(state, event);
    case "step.skipped":
      return checkSkip(state, event);
    case "cancel.propagated":
      return checkStopped(state, event);
    default:
      return OK;
  }
}

export function checkSignalsAndGates(state: RunState, event: Event): Verdict {
  switch (event.kind) {
    case "signal.awaited":
    case "signal.abandoned": {
      const { stepId } = event.data;
      if (stepId !== undefined && !state.steps[stepId]) {
        return reject("signal-step-known", `unknown step ${stepId}`);
      }
      if (event.kind === "signal.awaited") return OK;
      // A delivery may have won the race, so no await is fine; an await on
      // the same step under another name or id is a mis-target.
      const mismatch =
        findAwait(state.signals, event.data) === -1 &&
        stepId !== undefined &&
        state.signals.awaited.some((a) => a.stepId === stepId);
      return mismatch
        ? reject(
            "abandon-matches-await",
            `signal.abandoned does not match step ${stepId}'s await`,
          )
        : OK;
    }
    case "gate.opened":
      return state.gates.some((g) => g.gateId === event.data.gateId)
        ? reject(
            "gate-opened-once",
            `gate ${event.data.gateId} is already open`,
          )
        : OK;
    // An answer is taken only while its gate is open, so a late or early
    // one never reaches a director.
    case "gate.cleared":
    case "input.answer":
      return state.gates.some((g) => g.gateId === event.data.gateId)
        ? OK
        : reject("gate-open", `gate ${event.data.gateId} is not open`);
    default:
      return OK;
  }
}

export function checkChildrenAndTurns(state: RunState, event: Event): Verdict {
  switch (event.kind) {
    case "child.spawned":
      return state.children[event.data.childRunId]
        ? reject("child-new", `child ${event.data.childRunId} already spawned`)
        : OK;
    case "child.cancelRequested":
      return state.children[event.data.childRunId]
        ? OK
        : reject("child-known", `unknown child ${event.data.childRunId}`);
    case "input.childEnded": {
      const child = state.children[event.data.childRunId];
      if (!child) {
        return reject("child-known", `unknown child ${event.data.childRunId}`);
      }
      return child.status === undefined
        ? OK
        : reject("child-ends-once", `child ${child.childRunId} has ended`);
    }
    case "turn.compacted": {
      const { fromSeq, toSeq } = event.data;
      return fromSeq <= toSeq && toSeq < event.seq
        ? OK
        : reject(
            "compaction-behind",
            `range [${String(fromSeq)}, ${String(toSeq)}] is not behind seq ${String(event.seq)}`,
          );
    }
    default:
      return OK;
  }
}

export function stopsLive(state: RunState, event: Event): boolean {
  if (event.kind !== "intent.isolation.stop") return false;
  const { sidecarId } = event.data.input;
  return state.isolation.some(
    (s) => s.sidecarId === sidecarId && s.status === "live",
  );
}

// An erasure names values already in the log; whether each is a value
// position of its event, or a blob an event lists as bytes, is the node's
// to judge, which reads those events.
export function checkErased(state: RunState, event: Event): Verdict {
  if (event.kind !== "values.erased") return OK;
  const positions = (event.data.values ?? []).filter((ref) => isPosition(ref));
  const ahead = positions.find((ref) => ref.seq > state.head);
  return ahead === undefined
    ? OK
    : reject(
        "erased-before",
        `values.erased names seq ${String(ahead.seq)}, past head ${String(state.head)}`,
      );
}
