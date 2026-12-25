import {
  spawnOrder,
  type ChildView,
  type RunState,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { childRunId } from "../definition/ids.ts";
import type { Flow } from "./definition.ts";
import { awaitedBy, deadlineTimer, intentOf, waitTimer } from "./record.ts";
import { idOrder, type Kind, type WorkflowStep } from "./steps.ts";
import { primitive as defined } from "./views.ts";

// What a running step waits on, read from the log alone: it may have begun as
// one the workflow no longer has, or has as another kind.

// The kinds of step an intent is of.
const ISSUERS = {
  "intent.tools.run": ["tool"],
  "intent.messaging.send": ["send"],
  "intent.access.decide": ["run", "loop"],
  module: ["call"],
} satisfies Record<string, readonly Kind[]>;

const runningIn = (state: RunState): StepView[] =>
  idOrder(state.steps)
    .map((id) => state.steps[id]!)
    .filter((step) => step.phase === "running");

// The running step whose effect `intent` is, a port's or a module's, and what
// the workflow says it runs, if it still has it.
export function runningEffect(
  d: Draft,
  flow: Flow,
  intent: { readonly kind: string; readonly data: { intentId: string } },
): [step: StepView, def: WorkflowStep | undefined] | [] {
  const kinds = Object.hasOwn(ISSUERS, intent.kind)
    ? ISSUERS[intent.kind as keyof typeof ISSUERS]
    : ISSUERS.module;
  const step = runningIn(d.state).find(({ stepId, attempt }) =>
    kinds.some((k) => intentOf(k, stepId, attempt) === intent.data.intentId),
  );
  return step ? [step, defined(flow, step.stepId)] : [];
}

// The running step a timer is the deadline or the wait of.
export function runningTimer(d: Draft, timerId: string): StepView | undefined {
  return runningIn(d.state).find(
    ({ stepId, attempt }) =>
      timerId === waitTimer(stepId) ||
      timerId === deadlineTimer(stepId, attempt),
  );
}

// Whether something the step began is still to come: a call, a child, an
// answer or a time. An input is not, for any may come or none.
export function underWay({ state }: Draft, step: StepView): boolean {
  const { stepId, attempt } = step;
  const issued = new Set(
    Object.values(ISSUERS)
      .flat()
      .map((kind) => intentOf(kind, stepId, attempt)),
  );
  return (
    state.inFlight.some(({ data }) => issued.has(data.intentId)) ||
    state.gates.some((gate) => gate.stepId === stepId) ||
    Object.values(state.children).some(
      (c) => c.stepId === stepId && !c.status && !c.cancelRequested,
    ) ||
    waits(state, stepId)
  );
}

const waits = (state: RunState, stepId: string): boolean =>
  state.timers.some((t) => !t.fired && t.timerId === waitTimer(stepId));

// The last child the step's attempt spawned, live or completed: of an earlier
// attempt the view holds those that failed, or that the step let go.
export function childOf(d: Draft, step: StepView): ChildView | undefined {
  const { stepId, attempt } = step;
  const own = childRunId(d.runId, stepId, attempt);
  return spawnOrder(d.state.children).findLast(
    (child) =>
      child.stepId === stepId &&
      !child.cancelRequested &&
      (child.status === undefined ||
        (child.status === "completed" &&
          (attempt === 1 || child.childRunId === own))),
  );
}

// The kinds a running step can have begun as, told by what its attempt
// issued. A run and a loop issue the same, and a map and a race nothing.
export function begunAs(d: Draft, step: StepView): readonly Kind[] {
  const { stepId, attempt } = step;
  const { state } = d;
  const issuer = Object.values(ISSUERS).find((kinds) =>
    kinds.some((kind) => state.intentIds.has(intentOf(kind, stepId, attempt))),
  );
  if (issuer !== undefined) return issuer;
  if (awaitedBy(state, stepId).length > 0) return ["receive"];
  if (waits(state, stepId)) return ["wait"];
  return childOf(d, step) === undefined ? ["map", "race"] : ["run", "loop"];
}

// Whether access has answered for a child the step has not started, before
// the cause of this decision.
export function hadLeave(d: Draft, step: StepView): boolean {
  const { cause, state } = d;
  const now = cause.type === "outcome" ? cause.event.data.intentId : undefined;
  const asked = ISSUERS["intent.access.decide"]
    .map((kind) => intentOf(kind, step.stepId, step.attempt))
    .filter((id) => state.intentIds.has(id));
  const open = new Set([now, ...state.inFlight.map((i) => i.data.intentId)]);
  return (
    asked.length > 0 &&
    !asked.some((id) => open.has(id)) &&
    childOf(d, step) === undefined
  );
}
