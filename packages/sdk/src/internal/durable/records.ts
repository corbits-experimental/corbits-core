import {
  parse,
  refValue,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import {
  STOP,
  hasEffect,
  isObject,
  kindOf,
  undoOf,
  type Asked,
  type DurableState,
  type StepRecord,
} from "./format.ts";
import { isRefused, isWhole } from "./refused.ts";

// What a run's log says of its steps: the record each was begun with, their
// order, which are at work and which are owed an undo.

export interface Begun {
  readonly id: string;
  readonly record: StepRecord;
}

// Whether a step is the function's own: neither a stop nor an undo. Its id
// says so, since a record may be one that cannot be read.
export const isUndo = (id: string): boolean => id.startsWith("undo-");
export const isOwn = (id: string): boolean => id !== STOP && !isUndo(id);

// What the value of each kind's key holds that the engine goes by. `with` and
// `request` may be anything, and an engine leaves out one that is nothing.
const text = "string" as const;
const VALUES = {
  call: type({ tool: text }),
  op: type({ module: text, op: text }),
  child: type({ director: text, "hash?": text }),
  prompt: type({
    source: { sourceId: text, "model?": text },
    instructions: text,
    about: text,
  }),
  gate: type({ type: "'approval' | 'answer'" }),
  signal: type({ name: text, "of?": text }),
  message: type({}),
  input: type({ kind: text }),
  sleep: type({ ms: "number" }),
  until: type({ at: text }),
  now: type({}),
  stop: type({}),
  undo: type({ step: text }),
};
const Codes = type({ "only?": "string[]", "unless?": "string[]" });

// Whether what no refusal looks at in a record's policy can be read.
function isPolicy(record: object): boolean {
  const { retry = {}, idempotent = true } = record as Record<string, unknown>;
  return idempotent === true && parse(Codes, retry).ok;
}

// r[durable.read.unreadable], but for what hangs on the step's id.
function isReadable(record: unknown): record is Partial<StepRecord> {
  if (!isObject(record)) return false;
  const kind = kindOf(record);
  if (kind === undefined || !isPolicy(record)) return false;
  const { n, undo, [kind]: value } = record as Record<string, unknown>;
  if (n !== undefined && !isWhole(n, 1, Number.MAX_SAFE_INTEGER)) return false;
  if (!isObject(value) || !parse(VALUES[kind], value).ok) return false;
  if (isRefused(record as Asked)) return false;
  return kind === "undo" || undo === undefined || isReadableUndo(undo);
}

function isReadableUndo(undo: unknown): boolean {
  // Its kind and its value first: an `outputAs` is held against its `with`.
  return isObject(undo) && isReadable(undo) && !isRefused(undo, true);
}

// A record is read once: its ref never changes, and a run of many steps is
// read again at each of its decisions.
const read = new WeakMap<object, Partial<StepRecord> | null>();

// The record a step holds, or null where it cannot be read.
export function recordOf(view: {
  stepId?: string;
  input?: unknown;
}): StepRecord | null {
  const { stepId = "", input } = view;
  if (typeof input !== "object" || input === null) return null;
  let record = read.get(input);
  if (record === undefined) {
    const value = refValue(input as never);
    record = isReadable(value) ? value : null;
    read.set(input, record);
  }
  if (isOwn(stepId) && record?.n === undefined) return null;
  return record as StepRecord | null;
}

// Two steps in the order begun. Only a log no engine wrote gives two one
// place.
const byPlace = (a: Begun, b: Begun): number =>
  a.record.n - b.record.n || (a.id < b.id ? -1 : 1);

// Whether a step's output was erased: its text is then the empty one, which
// no ref is.
export const isErased = (view: {
  readonly output?: { ref: string };
}): boolean => view.output?.ref === "";

// The steps a function cannot be held against, by id: those whose record
// cannot be read, and its own whose output is there no more to be handed on.
export const unknown = (state: RunState): string[] =>
  Object.values(state.steps)
    .filter(
      (view) =>
        recordOf(view) === null || (isOwn(view.stepId) && isErased(view)),
    )
    .map((view) => view.stepId as string)
    .toSorted();

// The function's own steps, in the order it began them. The view is keyed
// and carries no order.
export function begun(state: RunState): Begun[] {
  return Object.values(state.steps)
    .flatMap((view) => {
      const id = view.stepId as string;
      const record = isOwn(id) ? recordOf(view) : null;
      return record === null ? [] : [{ id, record }];
    })
    .toSorted(byPlace);
}

// Steps in the order they are waited for and let go: the function's own as
// they began, then the undos, that of the step begun last first, then an
// undo whose step cannot be read, and those that cannot be read themselves.
export function inOrder(state: RunState, ids: readonly string[]): string[] {
  const placeOf = (id: string): [rank: number, place: number] => {
    const record = recordOf(state.steps[id] ?? {});
    if (record === null) return [3, 0];
    if (isOwn(id)) return [0, record.n];
    const undone = state.steps[id.replace(/^undo-/u, "")];
    const n = undone && recordOf(undone)?.n;
    return n === undefined ? [2, 0] : [1, -n];
  };
  return ids
    .map((id) => ({ id, at: placeOf(id) }))
    .toSorted(
      ({ id: a, at: [rankA, placeA] }, { id: b, at: [rankB, placeB] }) =>
        rankA - rankB || placeA - placeB || (a < b ? -1 : 1),
    )
    .map(({ id }) => id);
}

export const callId = (id: string, attempt: number): string =>
  `${id}-${String(attempt)}`;

// Tells whether a call of any attempt of a step, or a child of it, has not
// answered yet.
export function unanswered(state: RunState): (id: string) => boolean {
  const calls = new Set(
    state.inFlight.map((e) => (e.data as { intentId: string }).intentId),
  );
  const parents = new Set(
    Object.values(state.children)
      .filter((c) => c.status === undefined)
      .map((c) => c.stepId as string),
  );
  return (id) => {
    if (parents.has(id)) return true;
    const attempts = calls.size === 0 ? 0 : (state.steps[id]?.attempt ?? 0);
    for (let nth = 1; nth <= attempts; nth += 1) {
      if (calls.has(callId(id, nth))) return true;
    }
    return false;
  };
}

const OPEN = new Set(["running", "scheduled", "pending"]);
export const isOpen = (view?: { readonly phase: string }): boolean =>
  view !== undefined && OPEN.has(view.phase);

export const doubted = (d: DurableState): Set<string> =>
  new Set(d.doubted.map((one) => one.step));

// Whether a step had its effect, or may have had, and has an undo. A
// function that completed has accepted what it was handed, so only a step
// it was not handed counts, one that an earlier attempt may have done twice,
// or one whose undo it asked for and did not get.
export function isOwed(
  state: RunState,
  doubts: ReadonlySet<string>,
  { id, record }: Begun,
): boolean {
  const view = state.steps[id];
  if (undoOf(record) === undefined || view === undefined) return false;
  if (doubts.has(id)) return true;
  if (view.phase === "completed") {
    const undone = state.steps[`undo-${id}`]?.phase ?? "completed";
    return state.status.status !== "completed" || undone !== "completed";
  }
  if (view.phase === "failed" || !hasEffect(record)) return false;
  return view.phase === "cancelled" || state.status.status !== "running";
}

// The steps that ever were owed an undo, the last begun first.
export function owed(state: RunState, d: DurableState): string[] {
  const doubts = doubted(d);
  return begun(state)
    .filter((one) => isOwed(state, doubts, one))
    .map((one) => one.id)
    .toReversed();
}
