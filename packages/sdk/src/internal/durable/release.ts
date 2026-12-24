import type { Book } from "./book.ts";
import { awaitNoMore } from "./early.ts";
import { undoneBy } from "./format.ts";

// Gives up what a step still holds, as far as it can be. The order is the
// format's. `stopping` is the reason its children are given for being
// stopped, where the function is over; else they are cancelled.
export function release(book: Book, step: string, stopping?: string): void {
  const nth = String(book.state.steps[step]?.attempt);
  book.clearTimer(`timeout-${step}-${nth}`);
  book.clearTimer(`retry-${step}-${nth}`);
  book.clearTimer(`sleep-${step}`);
  const undone = undoneBy(book.record(step));
  // The undo it awaits, not begun, waits for its step on behalf of no other.
  if (
    undone !== undefined &&
    book.awaiting(undone).every((other) => other === step)
  ) {
    book.clearTimer(`quiet-${undone}`);
  }
  if (book.state.gates.some((g) => g.gateId === step)) {
    book.append("gate.cleared", { gateId: step });
  }
  awaitNoMore(book, step);
  for (const child of Object.values(book.state.children)) {
    const { stepId, childRunId, status, cancelRequested } = child;
    if (stepId !== step || status || cancelRequested) continue;
    const input = { kind: "input.durable:stop", data: { reason: stopping } };
    const how = stopping === undefined ? {} : { input };
    book.append("child.cancelRequested", { childRunId, ...how });
  }
}

// `by` is the step the function was last handed: what this one lost to.
export function letGo(
  book: Book,
  step: string,
  by: string | undefined,
  stopping?: string,
): void {
  release(book, step, stopping);
  const why = by === undefined ? {} : { by };
  book.append("cancel.propagated", { stepId: step, ...why });
}
