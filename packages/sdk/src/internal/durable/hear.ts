import {
  MAX_DEPTH,
  type Cause,
  type Failure,
} from "@corbits-experimental/core-protocol";
import { fail, give, ofChild, ofOutcome, type Gave } from "./answers.ts";
import type { Book } from "./book.ts";
import { takes } from "./early.ts";
import { callId, recordOf } from "./records.ts";
import { isDeeper } from "./refused.ts";
import { beginAgain, beginAwaited, settle, settleReady } from "./steps.ts";
import { lateCall, lateChild } from "./undo.ts";

// The deepest value an event of the module can hold: the event, its data and
// the module's own data lie around it.
const DEEPEST_NOTED = MAX_DEPTH - 3;

type InputEvent = (Cause & { type: "input" })["event"];
type DataOf<K extends InputEvent["kind"]> = Extract<
  InputEvent,
  { kind: K }
>["data"];

// What the cause of a decision means for the steps, whatever the function
// now is: a parked run and one being undone hear it alike.
export function hear(book: Book): void {
  const { cause } = book;
  if (cause.type === "outcome") hearOutcome(book, cause);
  else if (cause.type === "input") hearInput(book, cause.event);
  beginAwaited(book);
}

function hearInput(book: Book, event: InputEvent): void {
  switch (event.kind) {
    case "input.timer":
      return hearTimer(book, event.data.timerId);
    case "input.answer": {
      const { gateId, answer, inputId } = event.data;
      // The gate of a parked run is no step's.
      if (!book.isOpen(gateId)) return;
      return settle(book, gateId, give(answer), inputId);
    }
    case "input.signal": {
      // The kernel has paired it with a wait, which it no longer lists.
      const step = book.running(
        (id) =>
          "signal" in book.record(id) &&
          !book.state.signals.awaited.some((a) => a.stepId === id),
      );
      if (step !== undefined) settle(book, step, give(event.data.payload));
      return;
    }
    case "input.childEnded":
      return hearChild(book, event.data);
    case "input.message": {
      const { content, payload } = event.data.message;
      return take(book, event.data.inputId, event.kind, content ?? payload);
    }
    case "input.cancel":
      return;
    default: {
      if (event.kind === "input.durable:stop") return;
      const { inputId, data } = event.data as never;
      take(book, inputId, event.kind, data);
    }
  }
}

// A message or a module's input goes to the first step that waits for it,
// and is kept when none does. One too deep to be kept is as nothing given:
// the input itself stands in the log.
function take(book: Book, inputId: string, kind: string, value: unknown): void {
  const step = book.running((id) => takes(book.record(id)) === kind);
  const data = value ?? null;
  const held = isDeeper(data, DEEPEST_NOTED) ? {} : { data };
  if (step === undefined) book.note("kept", { inputId, kind, ...held });
  else settle(book, step, give(data), inputId);
}

function hearTimer(book: Book, timerId: string): void {
  for (const id of book.open()) {
    const { phase, attempt } = book.state.steps[id]!;
    const nth = String(attempt);
    if (phase === "pending" && timerId === `retry-${id}-${nth}`) {
      // Nobody knows what a step that cannot be read would do again.
      if (recordOf(book.state.steps[id]!) === null) return;
      beginAgain(book, id);
      // What it waits for may have come since its last attempt, and the
      // function, which has been handed nothing, will not run to take it.
      settleReady(book);
      return;
    }
    if (phase !== "running") continue;
    if (timerId === `sleep-${id}`) return settle(book, id, give(null));
    if (timerId === `timeout-${id}-${nth}`) {
      const message = `${id} took too long`;
      return settle(book, id, fail({ code: "timeout", message }));
    }
  }
}

function hearOutcome(book: Book, cause: Cause & { type: "outcome" }): void {
  const { kind, data } = cause.event;
  const { intentId, result } = data as {
    intentId: string;
    result: { ok: boolean; output: never; error: Failure };
  };
  if (kind === "outcome.inference.complete" && result.ok) {
    const { usage, served } = result.output as never;
    const { source } = (cause.intent.data as { input: { source: object } })
      .input;
    book.append("usage.recorded", { usage, source: served ?? source });
  }
  const gave = ofOutcome(kind, result);
  const step = book.running((id, nth) => callId(id, nth) === intentId);
  if (step === undefined) keepLate(book, lateCall(book.state, intentId), gave);
  else settle(book, step, gave);
}

function hearChild(book: Book, data: DataOf<"input.childEnded">): void {
  const { childRunId } = data;
  const gave = ofChild(data.end);
  const step = book.running((id, nth) => book.childId(id, nth) === childRunId);
  if (step === undefined) {
    keepLate(book, lateChild(book.state, childRunId), gave);
  } else settle(book, step, gave);
}

// An output that comes when its step no longer waits for it is kept for the
// step's undo.
function keepLate(book: Book, step: string | undefined, gave: Gave): void {
  if (step === undefined || !gave.ok) return;
  const isHeld = !isDeeper(gave.value, DEEPEST_NOTED);
  book.note("late", { step, ...(isHeld ? { output: gave.value } : {}) });
}
