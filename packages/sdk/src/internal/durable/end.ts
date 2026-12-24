import {
  jsonRef,
  refValue,
  type Cause,
  type Failure,
} from "@corbits-experimental/core-protocol";
import type { Book } from "./book.ts";
import { CHANGED, STOP } from "./format.ts";
import { isOwn, isUndo, owed, recordOf } from "./records.ts";
import { letGo } from "./release.ts";
import { beginUndo } from "./steps.ts";

// How a function is ended, by itself or from outside, and what it did is
// undone: from the log alone, whatever the function now is.

export interface Stopped {
  readonly error: Failure;
  // The reason, where whoever ended the function gave one.
  readonly reason?: string | undefined;
  readonly taken: { readonly inputId: string; readonly data: unknown };
}

// Whether the cause ends the function: a stop, or a denial of changed code
// at a gate the run is parked at.
export function stopOf(
  cause: Cause,
  parkedAt: readonly string[],
): Stopped | undefined {
  if (cause.type !== "input") return undefined;
  const { kind, data } = cause.event;
  if ((kind as string) === "input.durable:stop") {
    const given = data as unknown as { inputId: string; data: object };
    const { reason } = given.data as { reason?: string };
    const message = reason ?? "the run was asked to stop";
    return { error: { code: "stopped", message }, reason, taken: given };
  }
  if (kind !== "input.answer") return undefined;
  const { gateId, answer, inputId } = data;
  if (!parkedAt.includes(gateId) || answer.decision !== "denied") {
    return undefined;
  }
  const { reason } = answer;
  const message = reason ?? "its function changed";
  const taken = { inputId, data: answer };
  return { error: { code: CHANGED, message }, reason, taken };
}

// A stop, or a denial at the gate, is a step of the run that took the input:
// it is what the open steps lose to.
export function stop(book: Book, { error, reason, taken }: Stopped): void {
  const at = { stepId: STOP, attempt: 1 };
  book.append("step.started", { ...at, input: jsonRef({ stop: {} }) });
  const { inputId, data } = taken;
  book.append("step.completed", { ...at, output: jsonRef(data), inputId });
  end(book, error, STOP, reason);
}

const isUnread = ({ state }: Book, step: string): boolean =>
  recordOf(state.steps[step]!) === null;

// The function is over. An undo at work is left at it: it is owed as much
// now as when a step asked for it. One that cannot be read is let go, since
// nobody can say what it waits for or would do again. A child is told the reason that was
// given, or else the code: words of this engine's own would be data in the
// child's log.
export function end(
  book: Book,
  error: Failure,
  by?: string,
  reason = error.code,
): void {
  for (const step of book.open()) {
    if (isOwn(step) || isUnread(book, step)) letGo(book, step, by, reason);
  }
  book.note("ended", { error });
  const parents = stopping(book);
  for (const step of book.steps) {
    const { timeoutMs } = parents.has(step) ? book.record(step) : {};
    if (timeoutMs !== undefined) book.setTimer(`quiet-${step}`, timeoutMs);
  }
}

// The steps a child of which was asked to stop, as the function was over,
// and has not ended.
function stopping(book: Book): Set<string> {
  const live = Object.values(book.state.children).filter(
    (c) => c.cancelInput !== undefined && c.status === undefined,
  );
  return new Set(live.map((c) => c.stepId as string));
}

// What the cause means for a child that was asked to stop: it ended, or its
// step's time limit has passed, and it is cancelled.
export function hearStopped(book: Book): void {
  const { cause } = book;
  if (cause.type !== "input") return;
  const { event } = cause;
  for (const child of Object.values(book.state.children)) {
    const { childRunId, stepId = "", cancelInput, status } = child;
    if (cancelInput === undefined) continue;
    const timerId = `quiet-${stepId}`;
    if (event.kind === "input.childEnded") {
      if (event.data.childRunId === childRunId) book.clearTimer(timerId);
    } else if (event.kind === "input.timer" && status === undefined) {
      if (event.data.timerId !== timerId) continue;
      book.append("child.cancelRequested", { childRunId });
    }
  }
}

// The step of the function that settled last.
function lastSettled({ state }: Book): string | undefined {
  const settled = Object.values(state.steps).filter(
    ({ stepId, phase, settledSeq }) =>
      isOwn(stepId) && phase !== "cancelled" && settledSeq !== undefined,
  );
  return settled.toSorted((a, b) => b.settledSeq! - a.settledSeq!)[0]?.stepId;
}

// Lets go of the steps still open that cannot be read, in a log whose function
// was ended by an engine that left them, or before they could not be read.
function letGoUnread(book: Book, error: Failure): void {
  const unread = book.open().filter((step) => isUnread(book, step));
  if (unread.length === 0) return;
  const { [STOP]: stopped } = book.state.steps;
  const { reason } = (refValue(stopped?.output) ?? {}) as { reason?: unknown };
  const by = stopped ? STOP : lastSettled(book);
  const told = typeof reason === "string" ? reason : error.code;
  for (const step of unread) letGo(book, step, by, told);
}

// The steps whose undo was begun and did not complete. That it was begun says
// that it was owed, though the doubt or the record that said so cannot be read.
const notUndone = ({ state }: Book): string[] =>
  Object.values(state.steps)
    .filter(({ stepId, phase }) => isUndo(stepId) && phase !== "completed")
    .map(({ stepId }) => stepId.slice("undo-".length));

// Runs the undos the log owes, the last step begun first, one at a time,
// then fails the run.
export function unwind(book: Book): void {
  const { error } = book.d.ended[0] as { error: Failure };
  letGoUnread(book, error);
  if (stopping(book).size > 0 || book.open().length > 0) return;
  for (const id of owed(book.state, book.d)) {
    const undo = `undo-${id}`;
    if (!book.state.steps[undo]) beginUndo(book, id);
    // One whose code is not carried any more has failed at once.
    if (!book.state.steps[undo] || book.isOpen(undo)) return;
  }
  const left = notUndone(book);
  const message = `${error.message}; not undone: ${left.join(", ")}`;
  const failure = left.length > 0 ? { code: "not-undone", message } : error;
  book.commands.push({ type: "fail", error: failure });
}
