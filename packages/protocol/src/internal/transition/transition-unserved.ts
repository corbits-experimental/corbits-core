import type { Event } from "../events/schema.ts";
import type { RunState } from "../projections/run-state.ts";
import { reject, type Verdict } from "./transition-result.ts";

// The node's two failures of a run no executor served say whether anything
// ran (§3.1): `schedule-to-start-exceeded` only on a log of `run.started`
// alone, `unserved-after-start` never there.
export function checkUnserved(state: RunState, event: Event): Verdict | null {
  if (event.kind !== "run.failed") return null;
  const { code } = event.data.error;
  const atStart = state.head === 1;
  if (code === "schedule-to-start-exceeded" && !atStart) {
    return reject(
      "unserved-codes",
      `run.failed schedule-to-start-exceeded at seq ${String(event.seq)}: an executor appended after run.started, so the run fails unserved-after-start`,
    );
  }
  if (code === "unserved-after-start" && atStart) {
    return reject(
      "unserved-codes",
      "run.failed unserved-after-start at seq 2: nothing ran, so the run fails schedule-to-start-exceeded",
    );
  }
  return null;
}

// A start no executor took in time is ended by the node before any director
// is resolved (§3.1): failed, or cancelled after the cancel it records.
export function endsUnserved(event: Event): boolean {
  return (
    event.kind === "input.cancel" ||
    (event.kind === "run.failed" &&
      event.data.error.code === "schedule-to-start-exceeded")
  );
}
