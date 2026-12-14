import { addressSelectors } from "./address.ts";
import { paths, stepField, type Selector } from "./selectors.ts";
import { idOrder, routeOf, type Steps, type WorkflowStep } from "./steps.ts";

// A step comes after what it reads: the steps its selectors
// read join its `after`, so writing one there as well changes nothing.

// What a step holds reads, beside its input and `when`: a wait's `until`,
// and where a run or a loop goes, when a selector says.
function heldOf(step: WorkflowStep): Selector[] {
  if ("wait" in step) return step.wait.until ? [step.wait.until] : [];
  if ("run" in step) return addressSelectors(step.run, step);
  return "loop" in step ? addressSelectors(step.loop, step) : [];
}

// What a step reads: its input, its `when`, and what it holds reads, a
// map's step's and a race's racers' among it (those read nothing else).
export function selectorsOf(step: WorkflowStep): Selector[] {
  const inner =
    "race" in step
      ? Object.values(step.race)
      : "map" in step
        ? [step.map]
        : [step];
  return [step.input, step.when, ...inner.flatMap((one) => heldOf(one))].filter(
    (s) => s !== undefined,
  );
}

function readsOf(step: WorkflowStep): Set<string> {
  const read = selectorsOf(step).flatMap((s) => paths(s));
  return new Set(read.flatMap((path) => stepField(path)?.[0] ?? []));
}

// Each step's `after` with every step it reads, in step-id order.
export function withReads(steps: Steps): Steps {
  const order = idOrder(steps);
  return Object.fromEntries(
    Object.entries(steps).map(([id, step]) => {
      const named = new Set([...(step.after ?? []), ...readsOf(step)]);
      const after = order.filter((other) => named.has(other));
      const { after: _written, ...rest } = step;
      return [id, after.length > 0 ? { ...rest, after } : rest];
    }),
  ) as Steps;
}

// The steps a step only comes after: written in its `after` and read by
// none of its selectors.
export function afterOnly(step: WorkflowStep): string[] {
  const read = readsOf(step);
  return (step.after ?? []).filter((dep) => !read.has(dep));
}

// The steps that route their failure to `id`, in step-id order.
export function sources(steps: Steps, id: string): string[] {
  return idOrder(steps).filter((other) => routeOf(steps[other]) === id);
}
