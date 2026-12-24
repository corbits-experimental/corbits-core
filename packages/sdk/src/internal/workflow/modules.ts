import {
  jsonRef,
  refValue,
  type Module,
  type ModuleInputEvent,
  type ModuleIntentEvent,
  type ModuleOutcomeEvent,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { modulesOf } from "../definition/modules.ts";
import type { Flow } from "./definition.ts";
import { completeStep, failStep, takes } from "./record.ts";
import { refusal } from "./refusal.ts";
import { runningEffect } from "./under-way.ts";
import { primitive, runs, stepIds, view } from "./views.ts";

// The workflow's steps that use a module: `call` calls an op and `receive`
// waits for an input.

function flowModules(flow: Flow): Module[] {
  return runs(flow).flatMap((step) =>
    "call" in step
      ? [step.call.module]
      : "receive" in step
        ? [step.receive.module]
        : [],
  );
}

// The modules a workflow carries, each once; two of one name are refused
// as `modules`.
export function carriedModules(flow: Flow): Module[] {
  try {
    return modulesOf(flow.id, flowModules(flow));
  } catch (error) {
    throw refusal((error as Error).message, "modules", error);
  }
}

// A module's input arrived: the first running receive step of its kind, in
// step-id order, that takes it completes with its data, and no other
// step sees it. A step whose `where` throws fails, and the input goes on.
export function onModuleInput(
  d: Draft,
  flow: Flow,
  event: ModuleInputEvent,
): void {
  // A parked run keeps it, for the steps that go on to take.
  if (d.held) return;
  const { inputId, data } = event.data;
  for (const stepId of stepIds(d.state, flow)) {
    const def = primitive(flow, stepId);
    const step = view(d.state, stepId);
    if (!def || !("receive" in def) || step?.phase !== "running") continue;
    if (def.receive.kind !== event.kind) continue;
    const took = takes(def, stepId, data, refValue(step.input));
    if (took === true) return completeStep(d, step, jsonRef(data), inputId);
    if (took !== false) failStep(d, def, step, took);
  }
}

// A call's op answered: its output is the step's, its failure the step's,
// through `retry` and `onFailure` like any failure.
export function onCall(
  d: Draft,
  flow: Flow,
  event: ModuleOutcomeEvent,
  intent: ModuleIntentEvent,
): void {
  const [step, def] = runningEffect(d, flow, intent);
  if (!step) return;
  const { result } = event.data;
  if (result.ok) completeStep(d, step, jsonRef(result.output));
  else failStep(d, def, step, result.error);
}
