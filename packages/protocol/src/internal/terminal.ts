import type { EventKind } from "./events/schema.ts";
import type { RunState } from "./projections/run-state.ts";

export const TERMINAL_KINDS: ReadonlySet<EventKind> = new Set<EventKind>([
  "run.completed",
  "run.failed",
  "run.cancelled",
]);

export function isTerminal(state: RunState): boolean {
  const { status } = state.status;
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}
