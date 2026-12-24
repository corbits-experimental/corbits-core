// Durable functions nobody chose, in a world as random: calls fail, answer
// late or never, inputs come early and twice, runs are stopped, cancelled
// and deployed to. The rows say what the engine writes for the cases someone
// thought of; this says what must hold of every other (durable-laws.ts). One
// seed is one run, so a failure names what to run again.

import { expect, test } from "bun:test";
import { durableCase, type DurableCase, type Mode } from "./durable-cases.ts";

const SEEDS = 300;
// Each test takes about two seconds alone; the suite runs files side by
// side, so it is given room.
const ROOM = { timeout: 60_000 };

const cases = (mode: Mode): DurableCase[] =>
  Array.from({ length: SEEDS }, (_, i) => durableCase(i + 1, mode));

const wrongOf = (all: readonly DurableCase[]): string[] =>
  all.flatMap(({ wrong }, i) =>
    wrong.map((w) => `seed ${String(i + 1)}: ${w}`),
  );

// The kinds of event the runs came to, so that a generator that no longer
// reaches a part of the engine fails here and is not taken for a pass.
const met = (all: readonly DurableCase[]): string[] => [
  ...new Set(
    all.flatMap(({ answer }) =>
      answer.log.map((event) => (event as { kind: string }).kind),
    ),
  ),
];

test(
  "a run whose code stays the same never parks, begins no step twice, never waits for nothing, gives each undo what its step gave and writes what a replay writes [durable.changed.when][durable.undo.output.known]",
  () => {
    const all = cases("same");
    expect(wrongOf(all)).toEqual([]);
    expect(met(all)).toEqual(
      expect.arrayContaining([
        "durable:doubted",
        "durable:ended",
        "durable:kept",
        "durable:late",
        "input.durable:stop",
        "input.refused",
        "run.cancelled",
        "run.completed",
        "run.failed",
      ]),
    );
  },
  ROOM,
);

test(
  "a run whose code changes under it goes on or parks, and holds to the same",
  () => {
    const all = cases("changed");
    expect(wrongOf(all)).toEqual([]);
    expect(met(all)).toContain("durable:parked");
  },
  ROOM,
);

test(
  "a run whose log holds records nobody can read names each, parks, and is stopped, denied and booked as any [durable.read.unreadable]",
  () => {
    const all = cases("unread");
    expect(wrongOf(all)).toEqual([]);
    expect(met(all)).toEqual(
      expect.arrayContaining(["durable:parked", "durable:ended"]),
    );
  },
  ROOM,
);

test("a seed gives the same run every time", () => {
  expect(durableCase(7, "changed")).toEqual(durableCase(7, "changed"));
});
