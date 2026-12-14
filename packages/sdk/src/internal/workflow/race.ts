import {
  jsonRef,
  refValue,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../draft.ts";
import type { Flow } from "./definition.ts";
import { completeStep, dropDeadline, failStep, waitTimer } from "./record.ts";
import { letGo } from "./settle.ts";
import { startStep } from "./start.ts";
import { racerIds } from "./racers.ts";
import { LIVE, primitive, view } from "./views.ts";

const decided = (step: StepView | undefined): boolean =>
  step?.phase === "completed" || step?.phase === "failed";

// A loser is stopped `by` the winner: one not started is skipped; a live
// one is let go as a deadline lets it go (its child asked to stop, its gate
// closed, its awaited input abandoned, its timers cleared) and cancelled.
function stop(d: Draft, id: string, by: string): void {
  const racer = view(d.state, id);
  if (!racer) {
    return d.append({ kind: "step.skipped", data: { stepId: id, by } });
  }
  if (!LIVE.has(racer.phase)) return;
  letGo(d, id);
  dropDeadline(d, racer);
  d.clearTimer(waitTimer(id));
  if (racer.timerId !== undefined) d.clearTimer(racer.timerId);
  d.append({ kind: "cancel.propagated", data: { stepId: id, by } });
}

// A running race starts its racers that wait (a receive, a wait) in the
// order of their names, then, if none of those settled as it started, those
// that act (a run, a tool, a loop), so nothing is asked of a port for a
// race already decided. The first racer to complete or fail for good, in
// log order, decides it, in the decision that settled it: every other
// racer is stopped, and the race completes with `{ winner, output }` or
// fails with the racer's failure, through its own `onFailure`.
export function fillRace(d: Draft, flow: Flow, raceId: string): void {
  const race = flow.steps[raceId];
  const step = view(d.state, raceId);
  if (!race || !("race" in race) || step?.phase !== "running") return;
  const ids = racerIds(raceId, race);
  const waits = (id: string): boolean => {
    const racer = primitive(flow, id) ?? {};
    return "receive" in racer || "wait" in racer;
  };
  const order = [
    ...ids.filter((id) => waits(id)),
    ...ids.filter((id) => !waits(id)),
  ];
  for (const id of order) {
    if (ids.some((other) => decided(view(d.state, other)))) break;
    const racer = view(d.state, id);
    if (!racer || racer.phase === "pending") startStep(d, flow, id);
  }
  const won = ids.map((id) => view(d.state, id)).find((s) => decided(s));
  if (!won) return;
  for (const id of ids) if (id !== won.stepId) stop(d, id, won.stepId);
  const name = won.stepId.slice(raceId.length + 1);
  if (won.phase === "completed") {
    const output = refValue(won.output) ?? null;
    return completeStep(d, step, jsonRef({ winner: name, output }));
  }
  const why = won.error?.message ?? "it failed";
  const message = `step ${raceId}: racer ${name} failed: ${why}`;
  failStep(d, race, step, { ...won.error, message }, true);
}
