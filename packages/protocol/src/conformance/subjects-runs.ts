import {
  executorRefusal,
  nodeDuties,
  parseEvent,
  runState,
  unservedVerdict,
  validateTransition,
  type Event,
  type RunState,
} from "../index.ts";
import { payloadPaths } from "../internal/events/positions.ts";
import { formatFailure } from "../internal/events/envelope.ts";
import { classifyKind } from "../internal/events/kinds.ts";
import { judgeTransition } from "../internal/transition/transition.ts";
import {
  eventsOf,
  type DutiesGiven,
  type ExecutorAccessGiven,
  type TransitionGiven,
  type UnservedGiven,
} from "./fixtures.ts";

// The reference's answer to each pure subject over events and runs
// (manifest.json `subject`): parsing, transitions, duties, positions and
// the executor door.

type Subject = (given: never) => unknown;

const refused = (code: string) => ({ refused: { code } });

// What refuses a value, read as the reader reads it: the
// format first, then the kind, then the kind's shape.
function refusalOf(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "shape";
  }
  if (formatFailure(value as { v?: unknown })) return "unsupported-format";
  const { kind } = value as { kind?: unknown };
  return typeof kind === "string" && classifyKind(kind).type === "unknown"
    ? "unknown-kind"
    : "shape";
}

// Folds every event but the last, each to be accepted, and gives the state
// before the last, and the last.
export function before(given: TransitionGiven): {
  state: RunState;
  last: Event;
} {
  const events = eventsOf("a transition row", given);
  const last = events.at(-1);
  if (last === undefined) throw new Error("a transition row with no events");
  let state = runState.init();
  for (const event of events.slice(0, -1)) {
    if (!judgeTransition(state, event).ok) {
      throw new Error(`event ${String(event.seq)} is refused`);
    }
    state = runState.fold([event], state);
  }
  return { state, last };
}

// The last event's refusal code, or the whole state after it, as JSON.
function transition(given: TransitionGiven): unknown {
  const { state, last } = before(given);
  const result = validateTransition(state, last);
  if (!result.ok) return refused(result.error.code);
  return JSON.parse(JSON.stringify(runState.fold([last], state))) as unknown;
}

const fold = (name: string, run: DutiesGiven["run"]): RunState =>
  runState.fold(eventsOf(name, run));

function duties(given: DutiesGiven): unknown {
  const runs = new Map(
    Object.entries(given.runs ?? {}).map(([id, run]) => [id, fold(id, run)]),
  );
  return nodeDuties(fold("run", given.run), (id) => runs.get(id));
}

// Each event appended by its kind, the input id it records and its failure
// code: an end's message is the node's own sentence.
function unserved(given: UnservedGiven): unknown {
  const verdict = unservedVerdict(fold("run", given.run), given.seen);
  const append = verdict.append.map(({ kind, data }) => {
    const { inputId, code, error } = data as {
      readonly inputId?: string;
      readonly code?: string;
      readonly error?: { readonly code?: string };
    };
    const named = code ?? error?.code;
    return {
      kind,
      ...(inputId === undefined ? {} : { inputId }),
      ...(named === undefined ? {} : { code: named }),
    };
  });
  return { append, ack: verdict.ack };
}

const answer = (refusal: { error: string } | undefined): unknown =>
  refusal === undefined ? "accepted" : refused(refusal.error);

// A waiting call is admitted first, then judged again on what changed.
function door(given: ExecutorAccessGiven): unknown {
  const { credential, call, facts, during } = given;
  const first = executorRefusal(credential, call, facts);
  if (during === undefined || first !== undefined) return answer(first);
  return answer(
    executorRefusal(
      during.credential ?? credential,
      call,
      during.facts ?? facts,
    ),
  );
}

// A log folded one event at a time (r[fixture.logs]): whether each is a
// legal transition from the log before it, and the state after it.
function replay(given: { events: Event[] }): unknown {
  const { init, reduce } = runState;
  let state = init();
  return given.events.map((event) => {
    const legal = validateTransition(state, event).ok;
    state = reduce(state, event);
    return { seq: event.seq, legal, state: JSON.parse(JSON.stringify(state)) };
  });
}

export const RUN_SUBJECTS: Readonly<Record<string, Subject>> = {
  "event.parse": (given: unknown) =>
    parseEvent(given).ok ? "accepted" : refused(refusalOf(given)),
  "run.transition": transition,
  "run.replay": replay,
  "node.duties": duties,
  "node.unserved": unserved,
  "value.positions": (given: { kind: string; data: unknown }) => [
    ...payloadPaths(given),
  ],
  "hub.executor-door": door,
};
