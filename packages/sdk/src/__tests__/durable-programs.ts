// Random durable functions, in the language of the durable rows
// (schemas/durable-run.schema.json): every kind of step, with and without a
// policy, in groups, races, loops and `try`. Names are few, so that steps
// often share one.

import type {
  Program,
  Statement,
} from "../internal/conformance/durable-program.ts";
import { retry, undo } from "./durable-undos.ts";
import type { Dice } from "./random.ts";

const literal = (value: unknown): object => ({ literal: value });

// Can be an id, but not with a number after it nor in a child's run id.
const LONG = "as-long-as-an-id-may-be-".repeat(4).slice(0, 80);

const KINDS: Readonly<Record<string, (dice: Dice) => object>> = {
  call: (dice) => ({
    tool: dice.pick(["a", "b", "c"]),
    // Now and then what no tool takes, which is refused.
    with: dice.may(0.02)
      ? literal([1])
      : { object: { v: { from: dice.pick(["input", "p", "e.code"]) } } },
  }),
  // Now and then an op there is not, or arguments its module refuses.
  op: (dice) => ({
    module: "payments",
    op: dice.may(0.05) ? "refund" : "charge",
    with: { object: { amount: literal(dice.may(0.05) ? "five" : 5) } },
  }),
  child: () => ({ director: "kid", with: literal(1) }),
  prompt: () => ({
    source: { sourceId: "default" },
    instructions: "Be brief.",
    about: literal("Greet."),
  }),
  gate: (dice) => ({
    type: dice.pick(["approval", "answer"]),
    ...dice.maybe(0.3, () => ({ request: literal("ok?") })),
  }),
  signal: (dice) => ({
    name: dice.may(0.95)
      ? dice.pick(["s", "t"])
      : dice.pick(["input.message", "input.payments:receipt"]),
    ...dice.maybe(0.3, () => ({ of: "k" })),
  }),
  message: () => ({}),
  input: () => ({ kind: "input.payments:receipt" }),
  sleep: (dice) => ({
    ms: dice.may(0.03) ? 3_153_600_000_001 : 1000 * dice.int(10),
  }),
  until: (dice) => ({
    at: literal(
      dice.may(0.9)
        ? "2026-11-25T10:00:00.000Z"
        : dice.pick(["soon", "2026-02-30T10:00:00.000Z"]),
    ),
  }),
  now: () => ({}),
  // Mostly of a step there may be; of any other it is refused.
  undo: (dice) => ({ step: dice.pick(["a", "a", "b", "c", "a-2", "kid"]) }),
};
// Calls come most often: they alone answer late, twice or never.
const WEIGHTED = [
  ...Object.keys(KINDS),
  "call",
  "call",
  "call",
  "call",
  "op",
  "undo",
  "undo",
];
const EFFECTS = new Set(["call", "op", "child"]);
// How often a kind has an undo. An undo has none: its key is the kind itself.
function undoneAt(kind: string): number {
  if (EFFECTS.has(kind)) return 0.5;
  return kind === "undo" ? 0 : 0.05;
}

// Ids, names that are none, and each with a number a repeat would be given.
const PLAIN = ["x", "x y", "2_x", "undo-x", "\u{1F4E6} x", "x-2", "x y-2"];
const NAMES = [...PLAIN, LONG, `${LONG}!`];

function ask(dice: Dice): Statement {
  const kind = dice.pick(WEIGHTED);
  const step = {
    [kind]: KINDS[kind]!(dice),
    ...dice.maybe(0.3, () => retry(dice)),
    ...dice.maybe(0.3, () => ({
      timeoutMs: dice.may(0.95) ? 5000 : dice.pick([0, 1.5]),
    })),
    ...dice.maybe(0.3, () => ({ idempotent: true })),
    ...dice.maybe(0.15, () => ({
      name: dice.pick(NAMES),
    })),
    ...dice.maybe(undoneAt(kind), () => ({
      undo: undo(dice),
    })),
  };
  const as = dice.maybe(0.5, () => ({ as: dice.pick(["p", "q"]) }));
  return { await: step, ...as } as unknown as Statement;
}

const isDone = { equals: [{ from: "r" }, literal("done")] };
const isOne = { equals: [{ from: "q.winner" }, literal("one")] };

type Block = (dice: Dice, inner: () => Program) => object;

const group: Block = (dice, inner) => ({
  all: dice.some(3, inner),
  ...dice.maybe(0.4, () => ({ most: 1 + dice.int(2) })),
  as: "p",
});

const race: Block = (dice, inner) => ({
  race: (dice.may(0.9) ? ["one", "two", "three"] : ["2", "1", "0"])
    .slice(0, 1 + dice.int(3))
    .map((name) => ({ name, do: inner() })),
  as: "q",
});

// A step with an undo, let go or failed or done, and then its undo awaited,
// by one step or by several.
const takenBack: Block = (dice, inner) => {
  const kind = dice.pick(["call", "call", "child"]);
  const step = {
    [kind]: KINDS[kind]!(dice),
    name: "u",
    undo: undo(dice),
    ...dice.maybe(0.4, () => ({ timeoutMs: 5000 })),
    ...dice.maybe(0.3, () => retry(dice)),
  };
  const back = (): object => ({
    await: {
      undo: { step: "u" },
      ...dice.maybe(0.3, () => ({ timeoutMs: 4000 })),
      ...dice.maybe(0.2, () => retry(dice)),
    },
    as: "p",
  });
  const done = { await: step, as: "q" };
  const begun = dice.may(0.5)
    ? done
    : {
        race: [
          { name: "one", do: [done] },
          { name: "two", do: inner() },
        ],
        as: "q",
      };
  const taking = dice.may(0.6)
    ? back()
    : { all: [[back()], [back()], ...dice.some(1, inner)], as: "p" };
  return { try: [begun, taking], catch: [back()], as: "e" };
};

// The statements that hold others, `inner` making a block of them.
// Races come most often: who won is what a replay has to get right.
const BLOCKS: readonly Block[] = [
  (dice, inner) => {
    const last = dice.maybe(0.4, () => ({ finally: [ask(dice)] }));
    // A `try` has one of the two at least.
    const isCaught = !("finally" in last) || dice.may(0.7);
    const caught = { catch: dice.may(0.5) ? inner() : [] };
    return { try: inner(), ...(isCaught ? caught : {}), ...last, as: "e" };
  },
  group,
  group,
  race,
  race,
  race,
  takenBack,
  takenBack,
  (dice, inner) => ({
    each: literal([1, 2, 3]),
    item: "i",
    do: inner(),
    most: 1 + dice.int(3),
    as: "p",
  }),
  // The lint takes an object written with a `then` for a promise.
  (_dice, inner) => ({
    if: isOne,
    ...Object.fromEntries(["then", "else"].map((key) => [key, inner()])),
  }),
  (_dice, inner) => ({ if: isOne, else: inner() }),
  // It waits for a call in every round, so no round can go on for ever by
  // itself.
  (_dice, inner) => ({
    repeat: [
      { await: { call: { tool: "a", with: { object: {} } } }, as: "r" },
      ...inner(),
    ],
    until: isDone,
  }),
];

function statement(dice: Dice, depth: number): Statement {
  if (dice.may(0.02)) return { fail: { code: "no", message: "no" } };
  if (dice.may(0.04)) {
    const to = { object: { winner: literal("one"), was: { from: "p" } } };
    return { set: dice.pick(["p", "q"]), to } as unknown as Statement;
  }
  if (depth === 0 || dice.may(0.45)) return ask(dice);
  const inner = (): Program => block(dice, depth - 1);
  return dice.pick(BLOCKS)(dice, inner) as Statement;
}

const block = (dice: Dice, depth: number): Program =>
  dice.some(3, () => statement(dice, depth));

export function program(dice: Dice): Program {
  const body = block(dice, 1 + dice.int(3));
  const from = dice.pick(["p", "p", "p", "e", "q"]);
  return dice.may(0.6) ? [...body, { return: { from } }] : body;
}

// What of a step may change under a run that has begun it.
const FREE: Readonly<Record<string, object>> = {
  child: { hash: "kid-2" },
  prompt: { instructions: "Be kind." },
  gate: { request: literal("still ok?") },
  sleep: { ms: 7000 },
};

function reworded(one: Extract<Statement, { await: object }>): Statement {
  const [kind = "", what] = Object.entries(one.await)[0] ?? [];
  const step = { [kind]: { ...(what as object | undefined), ...FREE[kind] } };
  const now = { ...one.await, ...step, timeoutMs: 9000 };
  return { ...one, await: now } as unknown as Statement;
}

// The same function after an edit, there or in a branch: a statement gone,
// a new one, all after it gone, a race that now waits for every racer, or a
// step asked for in other words.
export function edited(dice: Dice, base: Program): Program {
  const at = dice.int(base.length);
  const one = base[at];
  if (one && "all" in one && dice.may(0.7)) {
    const nth = dice.int(one.all.length);
    const all = one.all.with(nth, edited(dice, one.all[nth]!));
    return base.with(at, { ...one, all });
  }
  if (one && "race" in one && dice.may(0.8)) {
    if (dice.may(0.3)) {
      return base.with(at, { all: one.race.map((racer) => racer.do) });
    }
    const nth = dice.int(one.race.length);
    const racer = one.race[nth]!;
    const now = { ...racer, do: edited(dice, racer.do) };
    return base.with(at, { ...one, race: one.race.with(nth, now) });
  }
  if (one && "await" in one && dice.may(0.3)) {
    return base.with(at, reworded(one));
  }
  return dice.pick([
    () => base.toSpliced(at, 1),
    () => base.toSpliced(at, 0, statement(dice, 1)),
    () => base.slice(0, at),
  ])();
}
