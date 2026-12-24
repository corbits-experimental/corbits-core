import type { Book } from "./book.ts";
import { DEEPEST, isDeeper, withOf } from "./refused.ts";
import {
  jcs,
  refValue,
  type RunState,
} from "@corbits-experimental/core-protocol";
import {
  undoOf,
  type Asked,
  type DurableState,
  type StepRecord,
  type Undo,
} from "./format.ts";
import { begun, callId, doubted, isErased, isOwed } from "./records.ts";

// What an undo is given of the step it takes back. An undo is fixed when
// its step begins, so it names the argument that receives the step's output
// and the engine sets it when the undo begins, from the log alone.

type Given = Readonly<Record<string, unknown>>;

// What the step gave, when that is one value. Two that differ may be two
// effects, and naming one would hide the other.
function outputOf(
  state: RunState,
  d: DurableState,
  id: string,
): { readonly value: unknown } | undefined {
  const view = state.steps[id];
  const late = d.late.filter((l) => l.step === id);
  // One that could not be recorded may differ from the others.
  if (late.some((l) => !Object.hasOwn(l, "output"))) return undefined;
  const gave = late.map((l) => l.output);
  if (view?.phase === "completed") {
    if (isErased(view)) return undefined;
    gave.push(refValue(view.output) ?? null);
  }
  if (new Set(gave.map((one) => jcs(one))).size !== 1) return undefined;
  return { value: gave[0] };
}

// The undo of a step as it is sent, which is also what its own record holds.
export function undoAsked(
  state: RunState,
  d: DurableState,
  id: string,
  undo: Undo,
): Asked {
  const { outputAs, ...asked } = undo;
  const output = outputAs === undefined ? undefined : outputOf(state, d, id);
  if (outputAs === undefined || output === undefined) return asked;
  const given = { ...(withOf(asked) as Given), [outputAs]: output.value };
  if (isDeeper(given, DEEPEST)) return asked;
  if ("call" in asked)
    return { ...asked, call: { ...asked.call, with: given } };
  if ("op" in asked) return { ...asked, op: { ...asked.op, with: given } };
  if (!("child" in asked)) return asked;
  return { ...asked, child: { ...asked.child, with: given } };
}

const isGiven = (record: StepRecord): boolean =>
  undoOf(record)?.outputAs !== undefined;

export function isUndoOwed(book: Book, id: string): boolean {
  const record = book.record(id) as StepRecord;
  return isOwed(book.state, doubted(book.d), { id, record });
}

// The step whose undo is to be given what this call answered, whichever of
// its attempts the call was.
export function lateCall(
  state: RunState,
  intentId: string,
): string | undefined {
  const isOwn = (id: string): boolean => {
    const attempts = state.steps[id]?.attempt ?? 0;
    const ids = Array.from({ length: attempts }, (_, i) => callId(id, i + 1));
    return ids.includes(intentId);
  };
  return begun(state).find(({ id, record }) => isGiven(record) && isOwn(id))
    ?.id;
}

export function lateChild(state: RunState, runId: string): string | undefined {
  const child = Object.values(state.children).find(
    (c) => c.childRunId === runId,
  );
  return begun(state).find(
    ({ id, record }) => id === child?.stepId && isGiven(record),
  )?.id;
}
