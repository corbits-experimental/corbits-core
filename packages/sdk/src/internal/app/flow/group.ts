import type { Flow as Engine } from "../../durable.ts";
import { Failed } from "../failed.ts";
import type { Flowing, Made } from "./made.ts";
import type { Step } from "./step.ts";

export type Waitable<T> = Step<T> | Flowing<T>;
export type Given<W> = W extends Waitable<infer T> ? T : never;
export type Racers = Readonly<Record<string, Waitable<unknown>>>;
export type All = <
  const W extends readonly Waitable<unknown>[] | Racers,
  const T extends number = 0,
>(
  all: W,
  options?: { concurrency?: number; tolerate?: T },
) => Flowing<{
  -readonly [K in keyof W]: Given<W[K]> | (T extends 0 ? never : null);
}>;
export type Race = <const W extends Racers>(
  racers: W,
) => Flowing<{ [K in keyof W]: { winner: K; output: Given<W[K]> } }[keyof W]>;

// A group is made like a step: one nobody waits for is a mistake too.
function group(
  made: Made,
  name: string,
  { of, run }: { of: readonly unknown[]; run: () => Flowing<unknown> },
): Flowing<unknown> {
  for (const one of of) made.use(one);
  const held: { self?: Flowing<unknown> } = {};
  held.self = (function* grouped(): Flowing<unknown> {
    made.use(held.self);
    made.check();
    return yield* run();
  })();
  made.make(held.self, name);
  return held.self;
}

function sparing(tolerate: number): (one: unknown) => Flowing<unknown> {
  let lost = 0;
  return function* spared(one) {
    try {
      return yield* one as Waitable<unknown>;
    } catch (error) {
      lost += 1;
      if (!(error instanceof Failed) || lost > tolerate) throw error;
      return null;
    }
  };
}

/** `flow.all`, from when it is named: what is made for its list is made after that. */
export function allOf(engine: Engine, made: Made): All {
  const mark = made.begin();
  const all = (
    given: readonly unknown[] | Racers,
    {
      concurrency = Infinity,
      tolerate = 0,
    }: { concurrency?: number; tolerate?: number } = {},
  ): Flowing<unknown> => {
    made.end(mark);
    const list = Object.values(given) as unknown[];
    const spared = sparing(tolerate);
    const run = function* everyone(): Flowing<unknown> {
      const steps = tolerate > 0 ? list.map((one) => spared(one)) : list;
      const gave = (yield* engine.all(
        steps as never,
        concurrency,
      )) as unknown[];
      return Array.isArray(given)
        ? gave
        : Object.fromEntries(Object.keys(given).map((k, i) => [k, gave[i]]));
    };
    return group(made, "flow.all", { of: list, run });
  };
  return all as All;
}

/** `flow.race`, from when it is named. */
export function raceOf(engine: Engine, made: Made): Race {
  const mark = made.begin();
  const race = (racers: Racers): Flowing<unknown> => {
    made.end(mark);
    const run = function* first(): Flowing<unknown> {
      const { winner, value } = (yield* engine.race(racers as never)) as {
        winner: string;
        value: unknown;
      };
      return { winner, output: value };
    };
    return group(made, "flow.race", { of: Object.values(racers), run });
  };
  return race as Race;
}
