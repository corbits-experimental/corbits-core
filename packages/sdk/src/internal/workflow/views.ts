import {
  parentOf,
  refValue,
  type RunState,
  type StepPhase,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Flow } from "./definition.ts";
import { racerIds } from "./racers.ts";
import { idOrder, type ItemStep, type WorkflowStep } from "./steps.ts";
import type { SelectorContext } from "./selectors.ts";

// A step that has started and not settled: running, or waiting on a retry.
export const LIVE: ReadonlySet<StepPhase> = new Set([
  "running",
  "scheduled",
  "pending",
]);

// What each step runs, in step-id order: a map's, its step, once per item;
// a race's, its racers.
export function runs(flow: Flow): ItemStep[] {
  return idOrder(flow.steps).flatMap((id) => {
    const step = flow.steps[id]!;
    if ("map" in step) return [step.map];
    if (!("race" in step)) return [step];
    return idOrder(step.race).map((name) => step.race[name]!);
  });
}

// The racer a step id names, reading its race's input; the definition
// refused any id two racers, or a racer and a step, would share.
function racer(flow: Flow, stepId: string): ItemStep | undefined {
  for (const [raceId, step] of Object.entries(flow.steps)) {
    if (!("race" in step)) continue;
    for (const [name, one] of Object.entries(step.race)) {
      const input = { from: `steps.${raceId}.input` };
      if (`${raceId}-${name}` === stepId) return { ...one, input };
    }
  }
  return undefined;
}

// A map's item `<map>-<index>` is its step, reading its item from the
// list the map started with.
function item(flow: Flow, stepId: string): ItemStep | undefined {
  const match = /^(.+)-(\d+)$/u.exec(stepId);
  const [, mapId = "", index = ""] = match ?? [];
  const map = Object.hasOwn(flow.steps, mapId) ? flow.steps[mapId] : undefined;
  if (map === undefined || !("map" in map)) return undefined;
  return { ...map.map, input: { from: `steps.${mapId}.input[${index}]` } };
}

export function primitive(
  flow: Flow,
  stepId: string,
): WorkflowStep | undefined {
  return Object.hasOwn(flow.steps, stepId)
    ? flow.steps[stepId]
    : (racer(flow, stepId) ?? item(flow, stepId));
}

export function view(state: RunState, stepId: string): StepView | undefined {
  return Object.hasOwn(state.steps, stepId) ? state.steps[stepId] : undefined;
}

// The item steps of a map that started: one per item of its input.
export function itemIds(state: RunState, mapId: string): string[] {
  const items: unknown = refValue(view(state, mapId)?.input);
  return Array.isArray(items)
    ? items.map((_, index) => `${mapId}-${String(index)}`)
    : [];
}

// Every step a run has: the workflow's, in step-id order, each map
// followed by its items and each race by its racers.
export function stepIds(state: RunState, flow: Flow): string[] {
  return idOrder(flow.steps).flatMap((id) => {
    const step = flow.steps[id]!;
    return [id].concat("map" in step ? itemIds(state, id) : racerIds(id, step));
  });
}

export function selectorContext(state: RunState): SelectorContext {
  // What a step has none of (a skipped one's input, the output of one that
  // failed or still runs) it has no key for, so a path to it does not resolve.
  const steps = Object.values(state.steps).map((step) => [
    step.stepId,
    {
      ...(step.input ? { input: refValue(step.input) } : {}),
      ...(step.output ? { output: refValue(step.output) } : {}),
      ...(step.error ? { error: step.error } : {}),
    },
  ]);
  // A workflow run as a child sees its parent's input, not the wrapper the
  // node builds around it.
  const parent = parentOf(state);
  const input = parent ? refValue(parent.input) : state.status.trigger?.payload;
  return {
    input,
    steps: Object.fromEntries(steps) as SelectorContext["steps"],
  };
}
