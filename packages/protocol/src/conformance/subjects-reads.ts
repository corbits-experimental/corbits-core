import {
  answers,
  childrenToLookUp,
  heldValues,
  isSettled,
  isTerminal,
  lastReply,
  openGates,
  parentOf,
  runReport,
  runState,
  spawnOrder,
  textOf,
  toolResults,
  totalUsage,
  treeUsage,
  type RunState,
  type ValuePosition,
  type WaitingOn,
} from "../index.ts";
import { eventsOf, type TransitionGiven } from "./fixtures.ts";

// The reference's answer to each pure subject that reads a run: its state's views, its report, the readers over it and the
// values its state holds. A row gives a run as a log (a golden prefix and
// events, every one folded) and these answer in JSON.

type Subject = (given: never) => unknown;

// A state as JSON: a set as its members in order, a map as an object, and
// a value the state leaves undefined as absent.
export function plain(value: unknown): unknown {
  if (value === undefined) return null;
  const text = JSON.stringify(value, (_, item: unknown) =>
    item instanceof Map
      ? Object.fromEntries(item)
      : item instanceof Set
        ? [...item]
        : item,
  );
  return JSON.parse(text) as unknown;
}

const folded = (name: string, run: TransitionGiven): RunState =>
  runState.fold(eventsOf(name, run));

// `run.fold`: the state after every event, or after the first `from`
// folded and the rest folded onto that state; the `views` named, or all.
interface FoldGiven {
  readonly run: TransitionGiven;
  readonly from?: number;
  readonly views?: readonly string[];
}

function fold({ run, from, views }: FoldGiven): unknown {
  const events = eventsOf("run", run);
  const state =
    from === undefined
      ? runState.fold(events)
      : runState.fold(events.slice(from), runState.fold(events.slice(0, from)));
  const whole = plain(state) as Record<string, unknown>;
  if (views === undefined) return whole;
  return Object.fromEntries(views.map((view) => [view, whole[view] ?? null]));
}

// `run.report`: the report of `run` within `tree` (the run alone when
// absent; the run is always the tree's first), without its state, and
// whether a node's `run` returns with it.
interface ReportGiven {
  readonly run: TransitionGiven;
  readonly tree?: readonly TransitionGiven[];
  readonly queued?: boolean;
}

function report({ run, tree = [], queued }: ReportGiven): unknown {
  const state = folded("run", run);
  const states = [state, ...tree.map((log, i) => folded(`tree ${i}`, log))];
  const { state: _state, ...shown } = runReport(state, states, queued);
  return plain({ ...shown, settled: isSettled(shown) });
}

// `run.reader`: one reader over the run's state, its
// events, or its tree (the run first).
type Reader =
  | "answers"
  | "childrenToLookUp"
  | "isTerminal"
  | "lastReply"
  | "openGates"
  | "parentOf"
  | "spawnOrder"
  | "toolResults"
  | "totalUsage"
  | "treeUsage";

interface ReaderGiven {
  readonly run: TransitionGiven;
  readonly reader: Reader;
  readonly tree?: readonly TransitionGiven[];
}

function reader({ run, reader: name, tree = [] }: ReaderGiven): unknown {
  const events = eventsOf("run", run);
  const state = runState.fold(events);
  const states = [state, ...tree.map((log, i) => folded(`tree ${i}`, log))];
  const readers: Record<Reader, () => unknown> = {
    answers: () => answers(events),
    childrenToLookUp: () => childrenToLookUp(state),
    isTerminal: () => isTerminal(state),
    lastReply: () => lastReply(state),
    openGates: () => openGates(states),
    parentOf: () => parentOf(state),
    spawnOrder: () => spawnOrder(state.children),
    toolResults: () => toolResults(state),
    totalUsage: () => totalUsage(state),
    treeUsage: () => treeUsage(state),
  };
  return plain(readers[name]());
}

// `value.held`: which of `values` the state holds once the first `through`
// events (every one when absent) are folded.
interface HeldGiven {
  readonly run: TransitionGiven;
  readonly through?: number;
  readonly values: readonly ValuePosition[];
}

function held({ run, through, values }: HeldGiven): unknown {
  const events = eventsOf("run", run);
  return heldValues(events.slice(0, through ?? events.length), values);
}

export const READ_SUBJECTS: Readonly<Record<string, Subject>> = {
  "run.fold": fold,
  "run.report": report,
  "run.reader": reader,
  "run.settled": (given: { status: string; waitingOn?: WaitingOn }) =>
    isSettled(given as Parameters<typeof isSettled>[0]),
  "run.text-of": (given: Parameters<typeof textOf>[0]) => textOf(given),
  "value.held": held,
};
