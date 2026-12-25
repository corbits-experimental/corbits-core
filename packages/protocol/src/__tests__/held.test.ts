// Which values a run's state holds is shown by the rows
// of conformance/reads/held.jsonl; what `heldValues` rests on is one
// invariant, checked here over every payload of the golden logs: no
// projection derives anything from inside a payload.

import { expect, test } from "bun:test";
import { goldenLogs } from "../conformance/index.ts";
import { runState, type Event } from "../index.ts";
import {
  payloadPaths,
  valueAt,
  withValue,
} from "../internal/events/positions.ts";
import { log } from "./transitions.ts";

// Logs holding every payload position of every kernel kind between them:
// the golden logs, and a message, which none of them holds.
const message = log(
  "run-held",
  [
    "run.started",
    { directorRef: "p", trigger: { type: "manual", payload: "go" } },
  ],
  [
    "input.message",
    {
      inputId: "m1",
      message: {
        from: "ada",
        content: "hi",
        payload: { a: 1 },
        attachments: [],
      },
    },
  ],
);
const corpus = [...Object.values(goldenLogs), message];

// Two stand-ins of each JSON type, unlike in content and in size, and the
// empty value an absent one is read as.
function standIns(value: unknown): unknown[] {
  if (typeof value === "string") return ["\u0000a", "\u0000bbbbbbbb", ""];
  if (Array.isArray(value)) return [["\u0000a"], ["\u0000b", "\u0000c"], []];
  return [{ "\u0000a": true }, { "\u0000b": 1, "\u0000c": [2] }, {}];
}

// Whether a fold carried any part of a stand-in into the state.
const carries = (state: unknown): boolean =>
  JSON.stringify(state, (_, value: unknown) =>
    value instanceof Map
      ? Object.fromEntries(value)
      : value instanceof Set
        ? [...value]
        : value,
  ).includes("\\u0000");

const plain = (state: unknown): unknown =>
  JSON.parse(
    JSON.stringify(state, (_, value: unknown) =>
      value instanceof Map
        ? Object.fromEntries(value)
        : value instanceof Set
          ? [...value]
          : value,
    ),
  );

const replaced = (
  events: readonly Event[],
  at: number,
  path: string,
  value: unknown,
): Event[] =>
  events.map((event, i) =>
    i === at
      ? ({ ...event, data: withValue(event.data, path, value) } as Event)
      : event,
  );

// What `heldValues` rests on: a value the state does not carry changed
// nothing in it, so whether it is there, erased or another value, every
// decision reads the same state.
test("no projection derives anything from a payload it does not carry [reading.held.no-derive]", () => {
  let free = 0;
  for (const events of corpus) {
    for (const [i, event] of events.entries()) {
      for (const path of payloadPaths(event)) {
        const value = valueAt(event.data, path);
        if (typeof value !== "object" && typeof value !== "string") continue;
        if (value === null) continue;
        const folds = standIns(value).map((standIn) =>
          runState.fold(replaced(events, i, path, standIn)),
        );
        if (folds.slice(0, 2).some((state) => carries(state))) continue;
        free += 1;
        const where = `${event.kind} ${path} at seq ${String(event.seq)}`;
        for (const state of folds)
          expect(plain(state), where).toEqual(plain(folds[0]));
      }
    }
  }
  expect(free).toBeGreaterThan(20);
});
