import {
  jsonRef,
  refValue,
  type StepView,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import { completeStep, dropDeadline, failStep, waitTimer } from "./record.ts";
import { letGo } from "./settle.ts";
import { startStep } from "./start.ts";
import { racerIds } from "./racers.ts";
import type { RaceStep, WorkflowStep } from "./steps.ts";
import { underWay } from "./under-way.ts";
import { isOpen, primitive, view } from "./views.ts";

// The racer that decided a race: the first to settle for good, which is the
// first in the log when several did while the run was parked.
export function decider(
  { state }: Draft,
  raceId: string,
  race: WorkflowStep,
): StepView | undefined {
  return racerIds(raceId, race)
    .map((id) => view(state, id))
    .filter((step) => step?.phase === "completed" || step?.phase === "failed")
    .toSorted((a, b) => (a?.settledSeq ?? 0) - (b?.settledSeq ?? 0))[0];
}

// A loser is stopped `by` the winner: one not started is skipped; a live
// one is let go as a deadline lets it go (its child asked to stop, its gate
// closed, its awaited input abandoned, its timers cleared) and cancelled.
function stop(d: Draft, id: string, by: string): void {
  const racer = view(d.state, id);
  if (!racer) {
    return d.append({ kind: "step.skipped", data: { stepId: id, by } });
  }
  if (!isOpen(racer)) return;
  letGo(d, id);
  dropDeadline(d, racer);
  d.clearTimer(waitTimer(id));
  if (racer.timerId !== undefined) d.clearTimer(racer.timerId);
  d.append({ kind: "cancel.propagated", data: { stepId: id, by } });
}

// The racers in the order they start: those that wait (a receive, a wait) in
// the order of their names, then those that act (a run, a tool, a loop).
function startOrder(flow: Flow, ids: readonly string[]): string[] {
  const waits = ids.filter((id) => {
    const racer = primitive(flow, id) ?? {};
    return "receive" in racer || "wait" in racer;
  });
  return [...waits, ...ids.filter((id) => !waits.includes(id))];
}

// The race ends as its winner did.
function endRace(
  d: Draft,
  race: RaceStep,
  step: StepView,
  won: StepView,
): void {
  const name = won.stepId.slice(step.stepId.length + 1);
  if (won.phase === "completed") {
    const output = refValue(won.output) ?? null;
    return completeStep(d, step, jsonRef({ winner: name, output }));
  }
  const why = won.error?.message ?? "it failed";
  const message = `step ${step.stepId}: racer ${name} failed: ${why}`;
  failStep(d, race, step, { ...won.error, message }, true);
}

// A running race starts its racers until one of them settles as it starts,
// so nothing is asked of a port for a race already decided. The first racer
// to complete or fail for good, in log order, decides it, in the decision
// that settled it: every other racer is stopped, and the race completes with
// `{ winner, output }` or fails with the racer's failure, through its own
// `onFailure`.
export function fillRace(d: Draft, flow: Flow, raceId: string): void {
  const race = flow.steps[raceId];
  const step = view(d.state, raceId);
  if (!race || !("race" in race) || step?.phase !== "running") return;
  // Begun as another kind: what it issued settles it.
  if (underWay(d, step)) return;
  const ids = racerIds(raceId, race);
  for (const id of startOrder(flow, ids)) {
    if (decider(d, raceId, race)) break;
    const racer = view(d.state, id);
    if (!racer || racer.phase === "pending") startStep(d, flow, id);
  }
  const won = decider(d, raceId, race);
  if (!won) return;
  for (const id of ids) if (id !== won.stepId) stop(d, id, won.stepId);
  endRace(d, race, step, won);
}
