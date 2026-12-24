import { jsonRef, refValue } from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import { completeStep, failStep } from "./record.ts";
import { startStep } from "./start.ts";
import { underWay } from "./under-way.ts";
import { itemIds, LIVE, view } from "./views.ts";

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
  const limit = map.concurrency ?? ids.length;
  const tolerate = map.tolerate ?? 0;
  for (const id of ids) {
    const item = view(d.state, id);
    if (item?.phase === "pending") startStep(d, flow, id);
    if (item) continue;
    const now = ids.map((other) => view(d.state, other)?.phase);
    const failed = now.filter((phase) => phase === "failed").length;
    const live = now.filter((phase) => phase && LIVE.has(phase)).length;
    if (failed > tolerate || live >= limit) break;
    startStep(d, flow, id);
  }
  const items = ids.map((id) => view(d.state, id));
  if (items.some((item) => item && LIVE.has(item.phase))) return;
  const failed = items.filter((item) => item?.phase === "failed");
  const first = failed[0];
  if (first && failed.length > tolerate) {
    const why = first.error?.message ?? "it failed";
    const message = `step ${mapId}: item ${first.stepId} failed: ${why}`;
    const error = { ...first.error, message };
    return failStep(d, map, step, error, true);
  }
  if (items.some((item) => !item)) return;
  const outputs = items.map((item) => refValue(item?.output) ?? null);
  completeStep(d, step, jsonRef(outputs));
}
