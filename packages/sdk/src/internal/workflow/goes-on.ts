import { refValue, type StepView } from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import { decider } from "./race.ts";
import { failOfAnotherKind } from "./record.ts";
import { spawnOn } from "./settle.ts";
import { startReceive } from "./effects.ts";
import { begunAs, hadLeave, underWay } from "./under-way.ts";
import { kindOf, type WorkflowStep } from "./steps.ts";
import { primitive, stepIds, view } from "./views.ts";

// A run goes on under another version: what was booked and not begun is begun,
// for the steps under way the workflow still has. One it has not is let be,
// for nothing waits for it.

function goOn(
  d: Draft,
  flow: Flow,
  def: WorkflowStep,
  step: StepView,
  isBack: boolean,
): void {
  // A gate that asks for leave of old is no wait: nobody is to answer it now.
  const spawns = "run" in def || "loop" in def;
  const isVoid = spawns && !isBack && hadLeave(d, step);
  if (!isVoid && underWay(d, step)) return;
  const input = refValue(step.input);
  // A race read any input, a map only a list: with another the map would
  // hold no item, and complete having done nothing.
  const same =
    begunAs(d, step).includes(kindOf(def)) &&
    (!("map" in def) || Array.isArray(input));
  if (!same) return failOfAnotherKind(d, def, step);
  if ("receive" in def) return startReceive(d, def, step, input);
  if (spawns) return spawnOn(d, flow, def, step, isVoid);
}

// Whether the step races and its race is decided, so it is about to be
// stopped.
function hasLost(d: Draft, flow: Flow, stepId: string): boolean {
  return Object.entries(flow.steps).some(
    ([id, step]) =>
      "race" in step &&
      stepId.startsWith(`${id}-`) &&
      Object.hasOwn(step.race, stepId.slice(id.length + 1)) &&
      decider(d, id, step) !== undefined,
  );
}

// The receives first, as a race starts its racers, so that nothing is begun
// for one that a kept input decides. `isBack`: under the version it was parked
// from, where what it asked for is as it was.
export function catchUp(d: Draft, flow: Flow, isBack: boolean): void {
  const ids = stepIds(d.state, flow).map(
    (id) => [id, primitive(flow, id)] as const,
  );
  const receives = ids.filter(([, def]) => def && "receive" in def);
  const others = ids.filter(([, def]) => def && !("receive" in def));
  for (const [stepId, def] of [...receives, ...others]) {
    const step = view(d.state, stepId);
    if (!def || step?.phase !== "running") continue;
    if (!hasLost(d, flow, stepId)) goOn(d, flow, def, step, isBack);
  }
}
