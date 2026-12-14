import {
  isDecisionEvent,
  parseEvent,
  runState,
  validateTransition,
  type Event,
  type RunId,
  type RunState,
} from "../index.ts";

// A log built one event at a time for the transition tests: each call to
// `ev` takes the next seq, so a test reads as the log it builds.

let seq = 0;

// Builds a valid envelope around (kind, data); seq follows the previous
// call, and a decision names run.started as its cause unless told otherwise.
export function ev(kind: string, data: unknown, extra: object = {}): Event {
  seq += 1;
  const raw = {
    v: 1,
    runId: "run-1",
    seq,
    id: `e${String(seq)}`,
    at: "2026-11-24T10:00:00.000Z",
    actor: { executorId: "executor-a", lease: 1 },
    kind,
    data,
  };
  const decision = isDecisionEvent(raw as Event) && kind !== "run.started";
  const caused = decision ? { causationId: "e1" } : {};
  const parsed = parseEvent({ ...raw, ...caused, ...extra });
  if (!parsed.ok) throw new TypeError(parsed.issues.join("; "));
  return parsed.value;
}

// A whole log of `runId` from (kind, data) pairs, unparsed: each takes the
// next seq, and every event after the first names the first as its cause.
export function log(runId: RunId, ...pairs: [string, unknown][]): Event[] {
  const at = "2026-11-24T10:00:00.000Z";
  const actor = { executorId: "x", lease: 1 };
  return pairs.map(([kind, data], i): Event => {
    const n = i + 1;
    const event = { v: 1, runId, seq: n, id: `e${String(n)}`, at, actor };
    const cause = n === 1 ? {} : { causationId: "e1" };
    return Object.assign(event, { kind, data }, cause) as Event;
  });
}

export const runStarted = (): Event =>
  ev("run.started", {
    directorRef: "p",
    trigger: { type: "manual", payload: null },
  });
export const resolved = (directorRef = "p", directorHash = "h"): Event =>
  ev("director.resolved", { directorRef, directorHash });

export function started(...rest: [string, unknown, object?][]): RunState {
  restart();
  const events = [
    runStarted(),
    resolved(),
    ...rest.map(([kind, data, extra]) => ev(kind, data, extra)),
  ];
  return runState.fold(events);
}

export function code(state: RunState, event: Event): string | undefined {
  const result = validateTransition(state, event);
  return result.ok ? undefined : result.error.code;
}

// The next event is judged against `state` at the same seq as the last.
export function again(): void {
  seq -= 1;
}

// The next event leaves a gap in the sequence.
export function skip(): void {
  seq += 1;
}

// The next event opens a new log.
export function restart(): void {
  seq = 0;
}

export const stepStart = (stepId: string, attempt = 1): [string, unknown] => [
  "step.started",
  { stepId, attempt, input: { ref: "in" } },
];
export const failure = { message: "boom" };
