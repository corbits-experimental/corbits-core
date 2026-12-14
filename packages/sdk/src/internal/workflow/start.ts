import {
  jsonRef,
  parse,
  receivedOf,
  type Failure,
  type StepView,
} from "@corbits-experimental/core-protocol";
import { isRecord } from "../common.ts";
import type { Draft } from "../draft.ts";
import { safeId } from "../ids.ts";
import type { Flow } from "./definition.ts";
import type {
  CallStep,
  ComputeStep,
  ReceiveStep,
  WaitStep,
  WorkflowStep,
} from "./steps.ts";
import { primitive as primitiveOf, selectorContext, view } from "./views.ts";
import { evaluate, type Resolved, type SelectorContext } from "./selectors.ts";
import { isSpawning, startSpawn } from "./spawn.ts";
import {
  called,
  completeAnswered,
  completeStep,
  deadlineTimer,
  effectIntentId,
  failStep,
  takes,
  waitTimer,
} from "./record.ts";

// A receive step takes the first input of its kind, in log order, that it
// matches and no step has taken, even one that came before it started (the
// module's state keeps them all; the steps record which were taken).
function startReceive(
  d: Draft,
  receive: ReceiveStep,
  step: StepView,
  value: unknown,
): void {
  const { module, name } = receive.receive;
  const taken = new Set(Object.values(d.state.steps).map((s) => s.inputId));
  for (const input of receivedOf(d.state, module)) {
    if (input.name !== name || taken.has(input.inputId)) continue;
    const took = takes(receive, step.stepId, input.data, value);
    if (took === false) continue;
    if (took !== true) return failStep(d, receive, step, took);
    return completeStep(d, step, jsonRef(input.data), input.inputId);
  }
  // Awaited under the input's kind, so a run's report says it waits on a
  // caller without the kernel reading the module.
  const signalName = receive.receive.kind;
  d.append({
    kind: "signal.awaited",
    data: { stepId: step.stepId, signalName },
  });
}

// The op's input must fit its shape; the step fails for good if it does
// not, as for an input that does not resolve.
function startCall(
  d: Draft,
  primitive: CallStep,
  step: StepView,
  value: unknown,
): void {
  const op = primitive.call;
  const input = parse(op.input, value);
  if (!input.ok) {
    const message = `step ${step.stepId}: its input does not fit ${op.ref}: ${input.issues.join("; ")}`;
    return failStep(
      d,
      primitive,
      step,
      { message, code: "invalid-input" },
      true,
    );
  }
  const intentId = safeId(effectIntentId(primitive, step.stepId, step.attempt));
  // The same on every attempt and naming the run: one call per step and run.
  const key = `${d.runId}/call-${step.stepId}`;
  d.module({ type: "module", kind: op.kind, data: input.value, intentId, key });
}

// Pure, so it settles in the decision that starts it, and trying again would
// answer the same: its failure is for good.
function runCompute(
  d: Draft,
  compute: ComputeStep,
  step: StepView,
  value: unknown,
): void {
  const fn = compute.compute as (input: unknown) => unknown;
  const said = called(
    () => fn(value),
    "compute-function",
    `step ${step.stepId}`,
  );
  if (!said.ok) return failStep(d, compute, step, said.error, true);
  const answer = said.value ?? null;
  completeAnswered(d, compute, step, jsonRef(answer), answer);
}

function dispatch(
  d: Draft,
  flow: Flow,
  primitive: WorkflowStep,
  step: StepView,
  value: unknown,
): void {
  const { stepId, attempt } = step;
  const intentId = effectIntentId(primitive, stepId, attempt);
  if ("call" in primitive) return startCall(d, primitive, step, value);
  if ("receive" in primitive) return startReceive(d, primitive, step, value);
  if ("compute" in primitive) return runCompute(d, primitive, step, value);
  if (isSpawning(primitive)) return startSpawn(d, flow, primitive, step);
  if ("tool" in primitive) {
    const args = isRecord(value) ? value : { input: value };
    const id = `${stepId}-${String(attempt)}`;
    const call = { id, name: primitive.tool, arguments: args };
    return d.issue("tools", "run", { call, grants: [] }, intentId);
  }
  if ("send" in primitive) {
    const { send: to, subject } = primitive;
    const payload = isRecord(value) ? value : { data: value };
    const message = {
      to,
      ...(subject === undefined ? {} : { subject }),
      ...(value === undefined ? {} : { payload }),
    };
    d.issue("messaging", "send", { message }, intentId);
  }
  // A map's items and a race's racers start as the workflow schedules
  // them; a wait, on its timer.
}

// When a wait step is due: `forMs` after it starts, or the time `until` reads.
function waitUntil(d: Draft, wait: WaitStep, ctx: SelectorContext): Resolved {
  const due = wait.wait;
  if (due.until === undefined) {
    return { ok: true, value: new Date(d.now + due.forMs).toISOString() };
  }
  const until = evaluate(due.until, ctx);
  if (!until.ok) return until;
  const ms = typeof until.value === "string" ? Date.parse(until.value) : NaN;
  return Number.isNaN(ms)
    ? {
        ok: false,
        message: `until needs a time, got ${JSON.stringify(until.value)}`,
      }
    : { ok: true, value: new Date(ms).toISOString() };
}

// Why a step that started cannot go on: an input or a wait time that does
// not resolve, a map's input that is no list.
function problemOf(
  stepId: string,
  primitive: WorkflowStep,
  resolved: Resolved,
  due: Resolved | undefined,
): Failure | undefined {
  const why = resolved.ok
    ? due && !due.ok
      ? `its wait did not resolve: ${due.message}`
      : "map" in primitive && !Array.isArray(resolved.value)
        ? `a map's input must be a list, got ${JSON.stringify(resolved.value)}`
        : undefined
    : `its input did not resolve: ${resolved.message}`;
  return why === undefined
    ? undefined
    : { message: `step ${stepId}: ${why}`, code: "invalid-input" };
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
  const input = jsonRef(value);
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
