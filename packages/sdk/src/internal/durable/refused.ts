import {
  IsoTime,
  awaitsInput,
  parse,
} from "@corbits-experimental/core-protocol";
import {
  isObject,
  isUndoKind,
  type Asked,
  type Retry,
  type Undo,
} from "./format.ts";

// What is refused where a function asks for it, since no log could hold it
// or no undo could be sent it. The step is never begun, and the function
// has the error at that place.

// A hundred years of 365 days, which the durations of every language hold. A
// limit that hung on the clock would refuse at a replay what it took at first.
const LONGEST = 3_153_600_000_000;
const DAY = 86_400_000;
const MOST_ATTEMPTS = 1000;

// The deepest a value given to a step may nest: a log's reader has a bound
// of its own, and the step's record and its intent lie around the value.
export const DEEPEST = 32;

// Whether a value nests deeper than `most`, an empty array or object being
// 1. Looked at no further, so a value that holds itself ends too.
export function isDeeper(value: unknown, most: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (most === 0) return true;
  return Object.values(value).some((one) => isDeeper(one, most - 1));
}

export function withOf(asked: Asked): unknown {
  if ("call" in asked) return asked.call.with;
  if ("op" in asked) return asked.op.with;
  return "child" in asked ? asked.child.with : undefined;
}

export const isWhole = (n: unknown, least: number, most: number): boolean =>
  Number.isSafeInteger(n) && Number(n) >= least && Number(n) <= most;

// Whether a time is one there is: 30 February has the form of an IsoTime, and
// names no instant a timer could fire at.
function isTime(at: string): boolean {
  if (!parse(IsoTime, at).ok) return false;
  const ms = Date.parse(at);
  return (
    !Number.isNaN(ms) &&
    new Date(ms).toISOString().slice(0, 19) === at.slice(0, 19)
  );
}

function checkRetry(retry: Retry): void {
  const { attempts, backoffMs, maxBackoffMs = DAY } = retry;
  if (!isWhole(attempts, 1, MOST_ATTEMPTS)) {
    throw new TypeError("a step is tried a whole number of times, 1 to 1000");
  }
  if (!isWhole(backoffMs, 0, DAY) || !isWhole(maxBackoffMs, 0, DAY)) {
    throw new TypeError("a retry waits for whole milliseconds, up to a day");
  }
}

// The value a step sends, or shows a person.
function given(asked: Asked): unknown {
  if ("prompt" in asked) return asked.prompt.about;
  return "gate" in asked ? asked.gate.request : withOf(asked);
}

export function checkAsked(asked: Asked): void {
  if ("call" in asked && !isObject(asked.call.with)) {
    throw new TypeError(`the tool "${asked.call.tool}" takes an object`);
  }
  if ("until" in asked && !isTime(asked.until.at)) {
    throw new TypeError(`"${asked.until.at}" is no time`);
  }
  if ("input" in asked) {
    const { kind } = asked.input;
    if (!awaitsInput(kind) || kind === "input.durable:stop") {
      throw new TypeError(`"${kind}" is no module's input a step can take`);
    }
  }
  if ("signal" in asked) {
    const { name } = asked.signal;
    if (name === "input.message" || awaitsInput(name)) {
      throw new TypeError(`"${name}" is an input's name and no signal's`);
    }
  }
  if (isDeeper(given(asked), DEEPEST)) {
    throw new TypeError("a step's value nests at most 32 deep");
  }
  const { timeoutMs = 1, retry } = asked;
  if (retry !== undefined) checkRetry(retry);
  const ms = "sleep" in asked ? asked.sleep.ms : 0;
  if (!isWhole(ms, 0, LONGEST) || !isWhole(timeoutMs, 1, LONGEST)) {
    throw new TypeError("a step waits for whole milliseconds, up to 100 years");
  }
}

// The key is in an undo's arguments only when the output is known. One the
// author set already would pass for an output, so it is refused.
export function checkUndo(undo: Undo): void {
  if (!isUndoKind(undo)) {
    throw new TypeError("an undo is one call, op or child, and has no undo");
  }
  const { outputAs } = undo;
  if (outputAs === undefined) return;
  if (typeof outputAs !== "string" || outputAs === "") {
    throw new TypeError("an output is given under a name");
  }
  const sent = withOf(undo);
  if (!isObject(sent)) {
    throw new TypeError(`an undo given "${outputAs}" takes an object`);
  }
  if (Object.hasOwn(sent, outputAs)) {
    throw new TypeError(`the undo's arguments hold "${outputAs}" already`);
  }
}

// Whether a step's record holds what would have been refused where it was
// asked for: no engine wrote it, and one that went by it would fail.
export function isRefused(asked: object, isUndo = false): boolean {
  try {
    if (isUndo) checkUndo(asked as Undo);
    else checkAsked(asked as Asked);
    return false;
  } catch {
    return true;
  }
}
