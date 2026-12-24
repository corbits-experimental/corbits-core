import { jsonRef, type Failure } from "@corbits-experimental/core-protocol";
import { fail, give, type Gave } from "./answers.ts";
import type { Book } from "./book.ts";
import { awaitInput, early } from "./early.ts";
import {
  hasEffect,
  isDoubtful,
  undoOf,
  undoneBy,
  type Asked,
} from "./format.ts";
import { isErased, isOwn, unanswered } from "./records.ts";
import { perform } from "./perform.ts";
import { release } from "./release.ts";
import { isUndoOwed, undoAsked } from "./undo.ts";

// A step's life: begun, settled, tried again or let go. All of it is read
// from the step's record, so it is the same whatever the function now is.

const DAY = 86_400_000;

export function begin(book: Book, step: string, record: Asked): void {
  const input = jsonRef(record);
  book.append("step.started", { stepId: step, attempt: 1, input });
  if (isOwn(step)) book.steps.push(step);
  start(book, step, record, 1);
}

export function beginAgain(book: Book, step: string): void {
  const { attempt, input } = book.state.steps[step]!;
  book.append("step.started", { stepId: step, attempt, input });
  start(book, step, book.record(step), attempt);
}

function start(book: Book, step: string, record: Asked, nth: number): void {
  // Code that took the run over may lack what the record names. The function
  // was told `invalid-arguments` where it asked; here nobody asked.
  const lack = book.lacks(record);
  if (lack) {
    return settle(book, step, fail({ ...lack, code: "not-carried" }));
  }
  const undone = undoneBy(record);
  const isWaiting = perform(book, step, record, nth);
  if (undone === undefined ? isWaiting : awaitUndo(book, undone)) return;
  book.ready.push(step);
}

// Has the undo of a step made, unless it is or need not be. False where a
// step that awaits it has its answer at once.
function awaitUndo(book: Book, step: string): boolean {
  const undo = `undo-${step}`;
  if (book.state.steps[undo]) return book.isOpen(undo);
  if (!isUndoOwed(book, step)) return false;
  beginUndo(book, step);
  return true;
}

// Begins the undos that steps await and that need wait no longer.
export function beginAwaited(book: Book): void {
  for (const id of book.awaiting()) {
    const step = undoneBy(book.record(id))!;
    if (!book.state.steps[`undo-${step}`]) beginUndo(book, step);
  }
}

// Begins the undo of a step once none of its calls is at work any more.
export function beginUndo(book: Book, step: string): void {
  const undo = undoOf(book.record(step));
  if (undo === undefined || !isQuiet(book, step)) return;
  begin(book, `undo-${step}`, undoAsked(book.state, book.d, step, undo));
}

// Whether no call of the step is still at work, or its own time limit has
// passed once more; sets the timer for that the first time it is asked.
function isQuiet(book: Book, step: string): boolean {
  const timerId = `quiet-${step}`;
  if (!unanswered(book.state)(step)) {
    book.clearTimer(timerId);
    return true;
  }
  const timer = book.state.timers.find((t) => t.timerId === timerId);
  if (timer?.fired) return true;
  const { timeoutMs } = book.record(step);
  if (!timer && timeoutMs !== undefined) book.setTimer(timerId, timeoutMs);
  return false;
}

export function settle(
  book: Book,
  step: string,
  gave: Gave,
  inputId?: string,
): void {
  const { attempt } = book.state.steps[step]!;
  const asked = book.record(step);
  release(book, step);
  const at = { stepId: step, attempt };
  if (gave.ok) {
    const output = jsonRef(gave.value);
    const took = inputId === undefined ? {} : { inputId };
    book.append("step.completed", { ...at, output, ...took });
    return settled(book, step, gave);
  }
  const { error } = gave;
  const isInDoubt = hasEffect(asked) && (gave.isCutOff || isDoubtful(error));
  const again = isTriedAgain(asked, error, attempt, isInDoubt);
  book.append("step.failed", { ...at, error, retriesExhausted: !again });
  if (isInDoubt && !book.d.doubted.some((d) => d.step === step)) {
    book.note("doubted", { step });
  }
  if (again) schedule(book, step, error, attempt + 1);
  else settled(book, step, gave);
}

// A step has settled for good: the function is handed it, and where it was
// an undo that steps await, so have they.
function settled(book: Book, step: string, gave: Gave): void {
  if (isOwn(step)) {
    book.settled.push(step);
    return;
  }
  for (const id of book.awaiting()) {
    if (step === `undo-${undoneBy(book.record(id))!}`) settle(book, id, gave);
  }
}

// durable.retry.when, its cases in order.
function isTriedAgain(
  asked: Asked,
  error: Failure,
  attempt: number,
  isInDoubt: boolean,
): boolean {
  const { retry, idempotent } = asked;
  const code = error.code ?? "";
  if (retry === undefined || attempt >= retry.attempts) return false;
  if (retry.unless?.includes(code)) return false;
  if (retry.only && !retry.only.includes(code)) return false;
  // Nobody knows what it did, which is no failure of its own.
  if (isInDoubt) return idempotent === true;
  return error.retryable !== false;
}

function schedule(
  book: Book,
  step: string,
  error: Failure,
  nextAttempt: number,
): void {
  const { backoffMs, maxBackoffMs = DAY } = book.record(step).retry!;
  const backoff = Math.min(backoffMs * 2 ** (nextAttempt - 2), maxBackoffMs);
  // A time holds whole milliseconds, and no less than was asked, which the
  // protocol bounds by a day.
  const wait = Math.max(backoff, Math.ceil(error.retryAfterMs ?? 0));
  const timerId = `retry-${step}-${String(nextAttempt)}`;
  const fireAt = book.setTimer(timerId, wait);
  const next = { stepId: step, nextAttempt, timerId, fireAt };
  book.append("step.attemptScheduled", next);
}

// What a step is given that awaits an undo which need not be made any more.
function undoneNow(book: Book, undo: string): Gave {
  const view = book.state.steps[undo];
  if (view === undefined || !isErased(view)) {
    return book.answer(undo) ?? give(null);
  }
  const message = `what ${undo} gave was erased`;
  return fail({ code: "unread", message });
}

// Settles the next step whose answer was there when it began, or, where a
// step before it took that, leaves it waiting. An early signal is taken here
// and not when its step begins: a step let go first leaves it. False when
// there is no such step.
export function settleReady(book: Book): boolean {
  const step = book.ready.shift();
  if (step === undefined) return false;
  if (book.state.steps[step]?.phase !== "running") return true;
  const asked = book.record(step);
  if ("now" in asked) {
    settle(book, step, give(book.now));
    return true;
  }
  const undone = undoneBy(asked);
  if (undone !== undefined) {
    settle(book, step, undoneNow(book, `undo-${undone}`));
    return true;
  }
  const found = early(book, asked);
  if (found === undefined || "signal" in asked) awaitInput(book, step, asked);
  if (found === undefined) return true;
  const inputId = "inputId" in found ? found.inputId : undefined;
  settle(book, step, give(found.data), inputId);
  return true;
}
