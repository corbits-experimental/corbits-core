import {
  jsonRef,
  type GateAnswer,
  type IntentEvent,
  type OutcomeEvent,
  type StepView,
} from "@corbits-experimental/core-protocol";
import { spawnWord, type Address } from "../children.ts";
import type { Draft } from "../draft.ts";
import { resolveAddress } from "./address.ts";
import type { Flow } from "./definition.ts";
import {
  effectIntentId,
  failStep,
  runningEffect,
  spawnChild,
} from "./record.ts";
import type { LoopStep, RunStep, WorkflowStep } from "./steps.ts";
import { selectorContext } from "./views.ts";

type Spawning = RunStep | LoopStep;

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
  d.issue("access", "decide", request, effectIntentId(step, stepId, attempt));
}

function refused(
  d: Draft,
  step: Spawning,
  view: StepView,
  what: string,
  reason: string | undefined,
): void {
  const why = reason === undefined || reason === "" ? "" : `: ${reason}`;
  const message = `step ${view.stepId}: ${what}${why}`;
  failStep(d, step, view, { message, code: "access-denied" }, true);
}

// Spawns once access allows it or a person approved it.
function allowed(d: Draft, step: Spawning, view: StepView): void {
  const resolved = addressOf(d, step, view);
  if (!resolved.ok) return failStep(d, step, view, resolved.error, true);
  spawn(d, step, view, resolved.address);
}

function wordOf(d: Draft, step: Spawning, view: StepView): string {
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
  if (!view || !step || !isSpawning(step)) return;
  const { result } = event.data;
  if (!result.ok) return failStep(d, step, view, result.error);
  const { decision, reason, request } = result.output;
  if (decision === "allow") return allowed(d, step, view);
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
  step: Spawning,
  view: StepView,
  answer: GateAnswer,
): void {
  if (answer.decision === "approved") return allowed(d, step, view);
  const what = `the request to start ${wordOf(d, step, view)} was declined`;
  refused(d, step, view, what, answer.reason?.trim());
}
