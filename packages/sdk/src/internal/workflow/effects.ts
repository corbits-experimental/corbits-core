import {
  jsonRef,
  parse,
  receivedOf,
  type StepView,
} from "@corbits-experimental/core-protocol";
import { isRecord } from "../definition/json.ts";
import type { Draft } from "../decision/draft.ts";
import {
  awaitedBy,
  called,
  completeAnswered,
  completeStep,
  effectIntentId,
  failStep,
  takes,
} from "./record.ts";
import type {
  CallStep,
  ComputeStep,
  ReceiveStep,
  SendStep,
  ToolStep,
} from "./steps.ts";

// What each kind of step does as it starts.

// A receive step takes the first input of its kind, in log order, that it
// matches and no step has taken, even one that came before it started (the
// module's state keeps them all; the steps record which were taken).
export function startReceive(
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
  const awaited = awaitedBy(d.state, step.stepId);
  if (awaited.some((one) => one.signalName === signalName)) return;
  d.append({
    kind: "signal.awaited",
    data: { stepId: step.stepId, signalName },
  });
}

// The op's input must fit its shape; the step fails for good if it does
// not, as for an input that does not resolve.
export function startCall(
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
  const intentId = effectIntentId(primitive, step.stepId, step.attempt);
  // The same on every attempt and naming the run: one call per step and run.
  const key = `${d.runId}/call-${step.stepId}`;
  d.module({ type: "module", kind: op.kind, data: input.value, intentId, key });
}

// Pure, so it settles in the decision that starts it, and trying again would
// answer the same: its failure is for good.
export function runCompute(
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

export function startTool(
  d: Draft,
  primitive: ToolStep,
  { stepId, attempt }: StepView,
  value: unknown,
): void {
  const id = `${stepId}-${String(attempt)}`;
  const args = isRecord(value) ? value : { input: value };
  const call = { id, name: primitive.tool, arguments: args };
  const intentId = effectIntentId(primitive, stepId, attempt);
  d.issue("tools", "run", { call, grants: [] }, intentId);
}

export function startSend(
  d: Draft,
  primitive: SendStep,
  { stepId, attempt }: StepView,
  value: unknown,
): void {
  const { send: to, subject } = primitive;
  const payload = isRecord(value) ? value : { data: value };
  const message = {
    to,
    ...(subject === undefined ? {} : { subject }),
    ...(value === undefined ? {} : { payload }),
  };
  const intentId = effectIntentId(primitive, stepId, attempt);
  d.issue("messaging", "send", { message }, intentId);
}
