import {
  jsonRef,
  refValue,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import { completeStep, failStep } from "./record.ts";
import { startStep } from "./start.ts";
import { underWay } from "./under-way.ts";
import type { MapStep } from "./steps.ts";
import { isOpen, itemIds, view } from "./views.ts";

const itemsOf = (d: Draft, ids: readonly string[]): (StepView | undefined)[] =>
  ids.map((id) => view(d.state, id));

const failedOf = (items: readonly (StepView | undefined)[]): StepView[] =>
  items.flatMap((item) => (item?.phase === "failed" ? [item] : []));

// Starts the items in order, those due again too, while there is room for
// one more and no more failed than the map tolerates.
function startItems(
  d: Draft,
  flow: Flow,
  { concurrency, tolerate = 0 }: MapStep,
  ids: readonly string[],
): void {
  for (const id of ids) {
    const item = view(d.state, id);
    if (item) {
      if (item.phase === "pending") startStep(d, flow, id);
      continue;
    }
    // Read anew each time: an item can settle as it starts.
    const items = itemsOf(d, ids);
    const live = items.filter((other) => isOpen(other)).length;
    if (failedOf(items).length > tolerate) return;
    if (live >= (concurrency ?? ids.length)) return;
    startStep(d, flow, id);
  }
}

// A running map starts its items in order, at most `concurrency` live at
// once, and stops starting them once more have failed than it tolerates.
// Once none is live it completes with their outputs, a tolerated failure
// reading null, or fails with the first failure; a live item is never
// cancelled for another's failure.
export function fillMap(d: Draft, flow: Flow, mapId: string): void {
  const map = flow.steps[mapId];
  const step = view(d.state, mapId);
  if (!map || !("map" in map) || step?.phase !== "running") return;
  // Begun as another kind: what it issued settles it.
  if (underWay(d, step)) return;
  const ids = itemIds(d.state, mapId);
  startItems(d, flow, map, ids);
  const items = itemsOf(d, ids);
  if (items.some((item) => isOpen(item))) return;
  const failed = failedOf(items);
  const [first] = failed;
  if (first && failed.length > (map.tolerate ?? 0)) {
    const why = first.error?.message ?? "it failed";
    const message = `step ${mapId}: item ${first.stepId} failed: ${why}`;
    const error = { ...first.error, message };
    return failStep(d, map, step, error, true);
  }
  if (items.some((item) => !item)) return;
  const outputs = items.map((item) => refValue(item?.output) ?? null);
  completeStep(d, step, jsonRef(outputs));
}
