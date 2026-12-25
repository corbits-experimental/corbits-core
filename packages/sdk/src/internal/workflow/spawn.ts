import {
  jsonRef,
  type GateAnswer,
  type IntentEvent,
  type OutcomeEvent,
  type StepView,
} from "@corbits-experimental/core-protocol";
import { spawnWord, type Address } from "../decision/children.ts";
import type { Draft } from "../decision/draft.ts";
import { resolveAddress } from "./address.ts";
import type { Flow } from "./definition.ts";
import {
  CHANGED,
  failOfAnotherKind,
  failStep,
  intentOf,
  spawnChild,
  type Spawning,
} from "./record.ts";
import { kindOf, type WorkflowStep } from "./steps.ts";
import { runningEffect } from "./under-way.ts";
import { selectorContext } from "./views.ts";

export function isSpawning(step: WorkflowStep): step is Spawning {
  return "run" in step || "loop" in step;
}

// The address the step spawns to, read as it started: its selectors read
// only steps that have settled and the run's input, so reading it again
// on the access decision or the answer gives the same address.
function addressOf(d: Draft, step: Spawning, view: StepView) {
  const child = "run" in step ? step.run : step.loop;
  return resolveAddress(view.stepId, child, step, selectorContext(d.state));
}

// A run step's child is its attempt's; a loop's first iteration is 1.
function spawn(
  d: Draft,
  step: Spawning,
  view: StepView,
  address: Address,
): void {
  const n = "run" in step ? view.attempt : 1;
  const input = view.input ?? jsonRef(null);
  spawnChild(d, view.stepId, address, n, input, step.scheduleToStartMs);
}

// Starts a run or a loop: at once when the definition fixed where it goes,
// else after one `access.decide`, whose
// allowing outcome then causes the `child.spawned`.
export function startSpawn(
  d: Draft,
  flow: Flow,
  step: Spawning,
  view: StepView,
): void {
  const resolved = addressOf(d, step, view);
  if (!resolved.ok) return failStep(d, step, view, resolved.error, true);
  const { address, fixed } = resolved;
  if (fixed) return spawn(d, step, view, address);
  const { stepId, attempt } = view;
  const request = {
    agent: `workflow:${flow.id}`,
    action: spawnWord(address),
    resource: `run:${d.runId}`,
    context: {
      stepId,
      ref: address.ref,
      ...(address.pool === undefined ? {} : { pool: address.pool }),
    },
  };
  const intentId = intentOf(kindOf(step), stepId, attempt);
  d.issue("access", "decide", request, intentId);
}

function refused(
  d: Draft,
  step: WorkflowStep | undefined,
  view: StepView,
  what: string,
  reason: string | undefined,
): void {
  const why = reason === undefined || reason === "" ? "" : `: ${reason}`;
  const message = `step ${view.stepId}: ${what}${why}`;
  failStep(d, step, view, { message, code: "access-denied" }, true);
}

// Spawns once access allows it or a person approved it.
export function allowed(d: Draft, step: Spawning, view: StepView): void {
  const resolved = addressOf(d, step, view);
  if (!resolved.ok) return failStep(d, step, view, resolved.error, true);
  spawn(d, step, view, resolved.address);
}

// The run goes on under another workflow, and the step had leave for a child
// it has not started, or waits for a person's. Leave is for the address it was
// asked for, which nothing keeps once access has answered: what this workflow
// fixes needs none, and for the rest the step fails, to ask anew by its
// `retry`.
export function leaveIsVoid(d: Draft, step: Spawning, view: StepView): void {
  for (const gate of d.state.gates.filter((g) => g.stepId === view.stepId)) {
    d.clear(gate.gateId);
  }
  const resolved = addressOf(d, step, view);
  if (!resolved.ok) return failStep(d, step, view, resolved.error, true);
  if (resolved.fixed) return spawn(d, step, view, resolved.address);
  failOfAnotherAddress(d, step, view);
}

function failOfAnotherAddress(d: Draft, step: Spawning, view: StepView): void {
  const message = `step ${view.stepId}: leave to start its child was asked under another workflow`;
  failStep(d, step, view, { message, code: CHANGED });
}

// Whether leave was asked for the address the step reads now: the workflow
// may have changed since.
function isLeaveFor({ data }: IntentEvent, { ref, pool }: Address): boolean {
  const { context } = data.input as {
    context?: { ref?: unknown; pool?: unknown };
  };
  return context?.ref === ref && context.pool === pool;
}

// It may start: at once, or, in a parked run, once that goes on.
function mayStart(
  d: Draft,
  step: WorkflowStep | undefined,
  view: StepView,
): void {
  if (d.held || step === undefined) return;
  if (isSpawning(step)) allowed(d, step, view);
  else failOfAnotherKind(d, step, view);
}

function wordOf(
  d: Draft,
  step: WorkflowStep | undefined,
  view: StepView,
): string {
  if (step === undefined || !isSpawning(step)) return "its child";
  const resolved = addressOf(d, step, view);
  return resolved.ok ? spawnWord(resolved.address) : "its child";
}

// Access answered a spawn: allow spawns, deny fails the step, and ask
// holds it behind an approval gate, as an agent's call is held.
export function onSpawnAccess(
  d: Draft,
  flow: Flow,
  event: OutcomeEvent<"access", "decide">,
  intent: IntentEvent,
): void {
  const [view, step] = runningEffect(d, flow, intent);
  if (!view) return;
  const { result } = event.data;
  if (!result.ok) return failStep(d, step, view, result.error);
  const { decision, reason, request } = result.output;
  const starts = step !== undefined && isSpawning(step);
  if (decision !== "deny" && starts) {
    const now = addressOf(d, step, view);
    if (!now.ok || now.fixed) return mayStart(d, step, view);
    if (!isLeaveFor(intent, now.address)) {
      return failOfAnotherAddress(d, step, view);
    }
  }
  if (decision === "allow" || (decision === "ask" && !starts)) {
    return mayStart(d, step, view);
  }
  if (decision === "deny") {
    return refused(
      d,
      step,
      view,
      `access denies ${wordOf(d, step, view)}`,
      reason,
    );
  }
  const { stepId, attempt } = view;
  const why = reason === undefined ? {} : { reason };
  d.gate(
    `approval-${stepId}-${String(attempt)}`,
    "approval",
    { stepId, ...why },
    request,
  );
}

// A person answered the approval: approved spawns, declined is a deny.
export function onSpawnAnswer(
  d: Draft,
  step: WorkflowStep | undefined,
  view: StepView,
  answer: GateAnswer,
): void {
  if (answer.decision === "approved") return mayStart(d, step, view);
  const what = `the request to start ${wordOf(d, step, view)} was declined`;
  refused(d, step, view, what, answer.reason?.trim());
}
