import {
  awaitsInput,
  jsonRef,
  parse,
  thrownMessage,
  type Failure,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Address } from "../children.ts";
import type { Draft } from "../draft.ts";
import { childRunId, safeId } from "../ids.ts";
import type { Flow } from "./definition.ts";
import {
  kindOf,
  routeOf,
  type ReceiveStep,
  type Shape,
  type WorkflowStep,
} from "./steps.ts";
import { primitive as defined, stepIds, view } from "./views.ts";

// What a step records as it settles: the events every kind of step writes.

export function effectIntentId(
  primitive: WorkflowStep,
  stepId: string,
  attempt: number,
): string {
  return `${kindOf(primitive)}-${stepId}-${String(attempt)}`;
}

export const deadlineTimer = (stepId: string, attempt: number): string =>
  safeId(`timeout-${stepId}-${String(attempt)}`);

export const waitTimer = (stepId: string): string => safeId(`wait-${stepId}`);

// A step that settles before its deadline drops it, so the timer never fires
// into a run that has moved on, and a receive step that settles stops
// awaiting its input.
export function dropDeadline(d: Draft, step: StepView): void {
  d.clearTimer(deadlineTimer(step.stepId, step.attempt));
  for (const awaited of d.state.signals.awaited) {
    if (awaited.stepId !== step.stepId) continue;
    if (!awaitsInput(awaited.signalName)) continue;
    d.append({ kind: "signal.abandoned", data: awaited });
  }
}

// `inputId`: the input a receive step took, which no other step may take.
export function completeStep(
  d: Draft,
  step: StepView,
  output: { ref: string },
  inputId?: string,
): void {
  dropDeadline(d, step);
  const { stepId, attempt } = step;
  const took = inputId === undefined ? {} : { inputId };
  d.append({
    kind: "step.completed",
    data: { stepId, attempt, output, ...took },
  });
}

// What a function a step holds answered, or, when it threw, the failure
// that is, with `code` and `said` before what it threw.
export function called<T>(
  fn: () => T,
  code: string,
  said: string,
): { ok: true; value: T } | { ok: false; error: Failure } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    const message = `${said}: ${thrownMessage(error)}`;
    return { ok: false, error: { message, code } };
  }
}

// Whether a receive step takes `data`; a `where` that throws fails it.
export function takes(
  receive: ReceiveStep,
  stepId: string,
  data: unknown,
  input: unknown,
): boolean | Failure {
  const { where } = receive;
  if (where === undefined) return true;
  const took = called(
    () => where(data, input),
    "receive-function",
    `step ${stepId}: where threw`,
  );
  return took.ok ? took.value : took.error;
}

export function spawnChild(
  d: Draft,
  stepId: string,
  address: Address,
  n: number,
  input: { ref: string },
  scheduleToStartMs: number | undefined,
): void {
  // Deterministic, so a recovered run re-derives the same child (`n`: the
  // step's attempt, the loop's iteration), under this one's version (§8.3).
  const child = childRunId(d.runId, stepId, n);
  const { ref: directorRef, hash: directorHash, pool } = address;
  const spawned = {
    childRunId: child,
    directorRef,
    ...(directorHash === undefined ? {} : { directorHash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    input,
  };
  d.append({ kind: "child.spawned", data: { stepId, ...spawned } });
}

// `final` marks a failure a retry cannot change, such as an input selector
// that does not resolve; so does the failure's own `retryable: false`. A
// retry waits at least the failure's `retryAfterMs`.
export function failStep(
  d: Draft,
  primitive: WorkflowStep,
  step: StepView,
  error: Failure,
  final = false,
): void {
  dropDeadline(d, step);
  const { stepId, attempt } = step;
  const retry = "retry" in primitive ? primitive.retry : undefined;
  const retryable = !final && error.retryable !== false;
  const fireAt =
    retryable && retry && attempt < retry.attempts
      ? d.retryAt(retry, attempt, error.retryAfterMs)
      : undefined;
  if (fireAt !== undefined) {
    const nextAttempt = attempt + 1;
    const timerId = safeId(`retry-${stepId}-${String(nextAttempt)}`);
    d.append({
      kind: "step.failed",
      data: { stepId, attempt, error, retriesExhausted: false },
    });
    d.timer(timerId, fireAt);
    d.append({
      kind: "step.attemptScheduled",
      data: { stepId, nextAttempt, timerId, fireAt },
    });
    return;
  }
  const route = routeOf(primitive);
  d.append({
    kind: "step.failed",
    data: {
      stepId,
      attempt,
      error,
      retriesExhausted: true,
      ...(route === undefined ? {} : { routedTo: route }),
    },
  });
}

// A reply that is text is read as JSON, then checked against the shape; a
// compute's answer is JSON already.
function fit(
  shape: Shape,
  value: unknown,
  text: boolean,
): { ok: true; value: unknown } | { ok: false; why: string } {
  let read = value;
  if (text && typeof value === "string") {
    try {
      read = JSON.parse(value) as unknown;
    } catch {
      return { ok: false, why: `its reply is not JSON: ${value}` };
    }
  }
  const parsed = parse(shape, read);
  return parsed.ok
    ? { ok: true, value: parsed.value }
    : {
        ok: false,
        why: `its output does not fit: ${parsed.issues.join("; ")}`,
      };
}

// Completes a run, tool or compute step with what it answered: as it is,
// or, with a `returns` shape, parsed and checked, completing with what fit
// and failing with code `invalid-output` when nothing does.
export function completeAnswered(
  d: Draft,
  primitive: WorkflowStep,
  step: StepView,
  output: { ref: string },
  value: unknown,
): void {
  const shape = "returns" in primitive ? primitive.returns : undefined;
  if (shape === undefined) return completeStep(d, step, output);
  const fitted = fit(shape, value, !("compute" in primitive));
  if (fitted.ok) return completeStep(d, step, jsonRef(fitted.value));
  const message = `step ${step.stepId}: ${fitted.why}`;
  failStep(d, primitive, step, { message, code: "invalid-output" });
}

// The running step whose effect `intent` is, a port's or a module's, and
// what it runs.
export function runningEffect(
  d: Draft,
  flow: Flow,
  intent: { readonly data: { readonly intentId: string } },
): [StepView, WorkflowStep] | [] {
  for (const stepId of stepIds(d.state, flow)) {
    const def = defined(flow, stepId);
    const step = view(d.state, stepId);
    if (!def || step?.phase !== "running") continue;
    const expected = effectIntentId(def, stepId, step.attempt);
    if (safeId(expected) === intent.data.intentId) return [step, def];
  }
  return [];
}
