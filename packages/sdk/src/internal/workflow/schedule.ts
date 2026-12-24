import {
  jsonRef,
  refValue,
  type RunState,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import { afterOnly, selectorsOf, sources } from "./after.ts";
import { fillMap } from "./map.ts";
import { fillRace } from "./race.ts";
import {
  evaluate,
  lacking,
  refOf,
  stepField,
  type Selector,
} from "./selectors.ts";
import { startStep } from "./start.ts";
import { idOrder, type WorkflowStep } from "./steps.ts";
import { LIVE, selectorContext, view } from "./views.ts";

// What a step it comes after is to a step `id`: done (completed, or routed
// its failure to `id`, which then reads its error), absent for good
// (skipped, or routed elsewhere), or still to come.
function standing(
  state: RunState,
  id: string,
  dep: string,
): "done" | "absent" | "open" {
  const step = view(state, dep);
  if (step?.phase === "completed") return "done";
  if (step?.phase === "routed") return step.routedTo === id ? "done" : "absent";
  return step?.phase === "skipped" ? "absent" : "open";
}

// A step lost to a failure, to `id`: it failed and routed elsewhere, or was
// skipped by a step that was lost.
function lost(state: RunState, id: string, dep: string): boolean {
  const step = view(state, dep);
  if (step?.phase === "routed") return step.routedTo !== id;
  return step?.phase === "skipped" && step.by !== undefined
    ? lost(state, id, step.by)
    : false;
}

// The steps a selector reads that have no value, step by step (a key
// missing deeper fails the step as it starts): a step's output once it
// completed, its error once it failed, its input once it started.
function lackingIn(state: RunState, selector: Selector): string[] {
  const has = (key: string, field: unknown): boolean => {
    const phase = view(state, key)?.phase;
    if (field === "output") return phase === "completed";
    if (field === "error") return phase === "routed" || phase === "failed";
    return phase !== undefined && phase !== "skipped";
  };
  return lacking(selector, has).flatMap((path) => stepField(path)?.[0] ?? []);
}

// What becomes of a step that has not started, once every step it comes
// after has settled: skipped `by` a step it reads that has no value (a lost
// one first), `by` a step it only comes after that was lost, or `by` the
// first of those when none of them completed. A route target also waits on
// the steps that route to it, and is skipped, `by` the first, once all
// settled and none routed here.
function fate(
  d: Draft,
  flow: Flow,
  id: string,
  step: WorkflowStep,
): "start" | "wait" | { by: string } {
  const after = step.after ?? [];
  const at = (dep: string) => standing(d.state, id, dep);
  if (after.some((dep) => at(dep) === "open")) return "wait";
  const gone = (dep: string): boolean => lost(d.state, id, dep);
  const lack = selectorsOf(step).flatMap((s) => lackingIn(d.state, s));
  const [missing] = lack;
  if (missing !== undefined) {
    return { by: lack.find((dep) => gone(dep)) ?? missing };
  }
  const only = afterOnly(step);
  const away = only.find((dep) => gone(dep));
  if (away !== undefined) return { by: away };
  const [first] = only;
  if (first !== undefined && !only.some((dep) => at(dep) === "done")) {
    return { by: first };
  }
  const routes = sources(flow.steps, id);
  const [source] = routes;
  if (source === undefined) return "start";
  if (routes.some((src) => view(d.state, src)?.routedTo === id)) {
    return "start";
  }
  return routes.some((src) => at(src) === "open") ? "wait" : { by: source };
}

// A step that has not started: skipped when it can never start (`by`), and
// once ready, skipped when its `when` reads false, started when true, and
// failed with code `invalid-when` when it reads anything else.
function consider(d: Draft, flow: Flow, id: string): void {
  const step = flow.steps[id];
  const what = step ? fate(d, flow, id, step) : "wait";
  if (!step || what === "wait") return;
  if (what !== "start") {
    return d.append({ kind: "step.skipped", data: { stepId: id, ...what } });
  }
  if (step.when === undefined) return startStep(d, flow, id);
  const when = evaluate(step.when, selectorContext(d.state));
  if (when.ok && when.value === false) {
    return d.append({ kind: "step.skipped", data: { stepId: id } });
  }
  if (when.ok && when.value === true) return startStep(d, flow, id);
  const why = when.ok
    ? `its when must read true or false, got ${JSON.stringify(when.value)}`
    : `its when did not resolve: ${when.message}`;
  startStep(d, flow, id, {
    message: `step ${id}: ${why}`,
    code: "invalid-when",
  });
}

// Why the first step the output reads and has no value from was skipped,
// so a run that needed it says so.
function skippedWhy(d: Draft, output: Selector): string {
  const skipped = lackingIn(d.state, output)
    .map((id) => view(d.state, id))
    .find((step) => step?.phase === "skipped");
  if (skipped === undefined) return "";
  const { stepId, by } = skipped;
  return by === undefined
    ? `: ${stepId} was skipped because its when read false`
    : `: ${stepId} was skipped by ${by}`;
}

// The first step, in step-id order, whose failure fails the run: one
// with no route; one routed by `compensate`, whatever became of the step it
// names; one routed by `onFailure` to a step that was skipped, or to one of
// another version's that never began and is not there now. A step that ran as
// a compensation is not among them, so a compensation that fails never
// replaces the error it compensates for.
function failing(
  d: Draft,
  flow: Flow,
  views: StepView[],
): StepView | undefined {
  const compensated = (step: StepView): boolean =>
    step.phase === "routed" &&
    flow.steps[step.stepId]?.compensate !== undefined;
  const compensations = new Set(
    views.filter((step) => compensated(step)).map((step) => step.routedTo),
  );
  const taken = (id: string): boolean =>
    view(d.state, id) === undefined
      ? Object.hasOwn(flow.steps, id)
      : view(d.state, id)?.phase !== "skipped";
  return views.find(
    (step) =>
      !compensations.has(step.stepId) &&
      (step.phase === "failed" ||
        compensated(step) ||
        (step.phase === "routed" && !taken(step.routedTo ?? ""))),
  );
}

function finish(d: Draft, flow: Flow): void {
  const all = idOrder(flow.steps).map((id) => view(d.state, id));
  if (all.some((step) => step && LIVE.has(step.phase))) return;
  const views = all.filter((step) => step !== undefined);
  const failed = failing(d, flow, views);
  if (failed) {
    d.fail(failed.error ?? { message: `step ${failed.stepId}: failed` });
    return;
  }
  if (flow.output) {
    const ctx = selectorContext(d.state);
    const output = evaluate(flow.output, ctx);
    if (output.ok) return d.complete(refOf(flow.output, ctx));
    const message = `workflow ${flow.id}: its output did not resolve: ${output.message}${skippedWhy(d, flow.output)}`;
    return d.fail({ message, code: "invalid-output" });
  }
  const outputs = Object.fromEntries(
    views.flatMap((step) =>
      step?.phase === "completed" ? [[step.stepId, refValue(step.output)]] : [],
    ),
  );
  d.complete(jsonRef(outputs));
}

// Start, skip and fill whatever is ready, again while that readies more (a
// step that settles as it starts readies its dependents within this one
// decision, wherever the workflow declares them); then end the run once
// nothing can move.
export function schedule(d: Draft, flow: Flow): void {
  if (d.held || d.ended || d.state.status.cancelRequested) return;
  for (let before = -1; before !== d.commands.length;) {
    before = d.commands.length;
    for (const id of idOrder(flow.steps)) {
      const step = view(d.state, id);
      if (step?.phase === "pending") startStep(d, flow, id);
      else if (!step) consider(d, flow, id);
      fillMap(d, flow, id);
      fillRace(d, flow, id);
    }
  }
  finish(d, flow);
}

// Cancellation is decided once and may only record: every step not yet
// settled (running, or waiting on a retry) is marked cancelled, in step id
// order. The state's keyed views carry no order, so the
// log's does not follow a map's. The executor aborts what is in flight and
// ends the run, and the node cancels every live child (§3.3).
export function cancel(d: Draft): void {
  for (const stepId of idOrder(d.state.steps)) {
    if (LIVE.has(d.state.steps[stepId]!.phase)) {
      d.append({ kind: "cancel.propagated", data: { stepId } });
    }
  }
}
