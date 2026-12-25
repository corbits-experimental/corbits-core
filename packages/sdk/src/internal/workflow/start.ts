import {
  jsonRef,
  type Failure,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import type { WorkflowStep } from "./steps.ts";
import { primitive as primitiveOf, selectorContext, view } from "./views.ts";
import { evaluate, refOf, type Resolved } from "./selectors.ts";
import {
  runCompute,
  startCall,
  startReceive,
  startSend,
  startTool,
} from "./effects.ts";
import { isSpawning, startSpawn } from "./spawn.ts";
import { waitUntil } from "./wait.ts";
import { deadlineTimer, failStep, waitTimer } from "./record.ts";

function dispatch(
  d: Draft,
  flow: Flow,
  primitive: WorkflowStep,
  step: StepView,
  value: unknown,
): void {
  if ("call" in primitive) return startCall(d, primitive, step, value);
  if ("receive" in primitive) return startReceive(d, primitive, step, value);
  if ("compute" in primitive) return runCompute(d, primitive, step, value);
  if (isSpawning(primitive)) return startSpawn(d, flow, primitive, step);
  if ("tool" in primitive) return startTool(d, primitive, step, value);
  if ("send" in primitive) return startSend(d, primitive, step, value);
  // A map's items and a race's racers start as the workflow schedules
  // them; a wait, on its timer.
}

// Why a step that started cannot go on: an input or a wait time that does
// not resolve, a map's input that is no list.
function problemOf(
  stepId: string,
  primitive: WorkflowStep,
  resolved: Resolved,
  due: Resolved | undefined,
): Failure | undefined {
  const invalid = (why: string): Failure => ({
    message: `step ${stepId}: ${why}`,
    code: "invalid-input",
  });
  if (!resolved.ok) {
    return invalid(`its input did not resolve: ${resolved.message}`);
  }
  if (due && !due.ok) {
    return invalid(`its wait did not resolve: ${due.message}`);
  }
  const { value } = resolved;
  return "map" in primitive && !Array.isArray(value)
    ? invalid(`a map's input must be a list, got ${JSON.stringify(value)}`)
    : undefined;
}

// Starts a step not yet started, or its next attempt once one is pending.
// `refused`: why the step fails as it starts, found before it (a `when`
// that read neither true nor false).
export function startStep(
  d: Draft,
  flow: Flow,
  stepId: string,
  refused?: Failure,
): void {
  const primitive = primitiveOf(flow, stepId);
  if (!primitive) return;
  const attempt = view(d.state, stepId)?.attempt ?? 1;
  const ctx = selectorContext(d.state);
  const resolved = primitive.input
    ? evaluate(primitive.input, ctx)
    : { ok: true as const, value: undefined };
  const value = resolved.ok ? resolved.value : null;
  const due = "wait" in primitive ? waitUntil(d, primitive, ctx) : undefined;
  const input =
    primitive.input && resolved.ok
      ? refOf(primitive.input, ctx)
      : jsonRef(value);
  d.append({ kind: "step.started", data: { stepId, attempt, input } });
  const step = { stepId, phase: "running" as const, attempt, input };
  const problem = refused ?? problemOf(stepId, primitive, resolved, due);
  if (problem !== undefined) {
    return failStep(d, primitive, step, problem, true);
  }
  const timeoutMs = "timeoutMs" in primitive ? primitive.timeoutMs : undefined;
  if (timeoutMs !== undefined) {
    const at = new Date(d.now + timeoutMs).toISOString();
    d.timer(deadlineTimer(stepId, attempt), at);
  }
  if (due?.ok) {
    d.timer(waitTimer(stepId), String(due.value));
  } else dispatch(d, flow, primitive, step, value);
}
