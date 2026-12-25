import { expect, test } from "bun:test";
import {
  compute,
  defineWorkflow,
  equals,
  firstOf,
  from,
  list,
  literal,
  object,
  type Selector,
  type WorkflowStep,
} from "../internal/lower.ts";
import { Draft } from "../internal/decision/draft.ts";
import { withReads } from "../internal/workflow/after.ts";
import { schedule } from "../internal/workflow/schedule.ts";
import { Log, STARTED } from "./log.ts";

// Small workflows drawn from the `when` vocabulary, each run on every
// combination of its input's values: a step `defineWorkflow` refuses
// never runs (it may start only to fail with code `invalid-when`), and where the
// rule claims to decide, a step it accepts runs in some run. A refused
// workflow is run through the scheduler itself, since no director holds
// it.

const VALUES = [true, false, "x"] as const;
type Steps = Record<string, WorkflowStep>;
type Rand = () => number;

// A fixed sequence (mulberry32), so a failure reproduces.
function seeded(seed: number): Rand {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
const pick = <T>(rand: Rand, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)] as T;

// Each step returns one key of the run's input, and throws when the
// input's `f` names it.
const body = compute(
  (v: { in: Record<string, unknown>; me: string; k: string }) => {
    if (v.in["f"] === v.me) throw new Error("boom");
    return v.in[v.k];
  },
);

// Where the rule claims to decide, a `when` never fails (that would fail
// the run): a bare `from` reads `t`, which is only ever true or false.
function when(
  rand: Rand,
  earlier: string[],
  decided: boolean,
): Selector | undefined {
  const paths = [
    "input.a",
    "input.b",
    "input.t",
    ...(decided ? [] : earlier.map((id) => `steps.${id}.output`)),
  ];
  const path = pick(rand, paths);
  const roll = rand();
  if (roll < 0.3) return undefined;
  if (roll < 0.5) return from(decided ? "input.t" : path);
  const values = path === "input.t" ? [true, false] : VALUES;
  return equals(from(path), literal(pick(rand, values)));
}

function read(
  rand: Rand,
  steps: Steps,
  other: string,
  decided: boolean,
): Selector {
  const output = from(`steps.${other}.output`);
  const kinds = decided
    ? [output, firstOf(output, literal(0))]
    : [
        output,
        firstOf(output, literal(0)),
        from(`steps.${other}.input`),
        ...(steps[other]?.onFailure ? [from(`steps.${other}.error`)] : []),
        firstOf(output, from(`steps.${pick(rand, Object.keys(steps))}.output`)),
      ];
  return pick(rand, kinds);
}

function generate(rand: Rand, decided: boolean): Steps {
  const ids = Array.from(
    { length: 2 + Math.floor(rand() * 4) },
    (_, i) => `s${String(i)}`,
  );
  const steps: Steps = {};
  ids.forEach((id, i) => {
    const earlier = ids.slice(0, i);
    const reads =
      earlier.length === 0
        ? []
        : Array.from({ length: Math.floor(rand() * 3) }, () =>
            read(rand, steps, pick(rand, earlier), decided),
          );
    const after = earlier
      .filter(() => rand() < (decided ? 0.15 : 0.25))
      .slice(0, decided ? 1 : 3);
    const routes = !decided && i < ids.length - 1 && rand() < 0.3;
    const w = when(rand, earlier, decided);
    steps[id] = {
      ...body,
      input: object({
        in: from("input"),
        me: literal(id),
        k: literal(pick(rand, ["a", "b"])),
        r: list(reads),
      }),
      ...(w ? { when: w } : {}),
      ...(after.length > 0 ? { after } : {}),
      ...(routes ? { onFailure: pick(rand, ids.slice(i + 1)) } : {}),
    } as WorkflowStep;
  });
  return steps;
}

// The step named by the refusal, if `defineWorkflow` refuses the steps.
function refused(steps: Steps): string | undefined {
  try {
    defineWorkflow({ id: "w", steps });
    return undefined;
  } catch (error) {
    const why = /^workflow w: step (\S+): can never run: /u.exec(
      (error as Error).message,
    );
    if (!why) throw error;
    return why[1];
  }
}

// Every step that ran in some run of the steps on these inputs.
function ran(steps: Steps, inputs: unknown[]): Set<string> {
  const flow = { id: "w", steps: withReads(steps) };
  const done = new Set<string>();
  for (const input of inputs) {
    const d = new Draft(new Log().started(input, "w").state(), STARTED);
    schedule(d, flow);
    for (const step of Object.values(d.state.steps)) {
      if (
        step.phase === "completed" ||
        (step.error && step.error.code !== "invalid-when")
      )
        done.add(step.stepId);
    }
  }
  return done;
}

const inputs = (fails: (string | null)[]): unknown[] =>
  VALUES.flatMap((a) =>
    VALUES.flatMap((b) =>
      [true, false].flatMap((t) => fails.map((f) => ({ a, b, t, f }))),
    ),
  );

test("a step that is refused never runs, whatever the input [sdk.workflow.when.never-runs.holds]", () => {
  const rand = seeded(3);
  let refusals = 0;
  for (let n = 0; n < 1000; n++) {
    const steps = generate(rand, false);
    const never = refused(steps);
    if (never === undefined) continue;
    refusals++;
    const all = inputs([null, ...Object.keys(steps)]);
    expect({ never, ran: ran(steps, all).has(never) }).toEqual({
      never,
      ran: false,
    });
  }
  expect(refusals).toBeGreaterThan(50);
});

test("where whens compare the run's input and steps read outputs, an accepted step runs on some input", () => {
  const rand = seeded(2);
  let accepted = 0;
  for (let n = 0; n < 400; n++) {
    const steps = generate(rand, true);
    if (refused(steps) !== undefined) continue;
    accepted++;
    expect([...ran(steps, inputs([null]))].toSorted()).toEqual(
      Object.keys(steps).toSorted(),
    );
  }
  expect(accepted).toBeGreaterThan(100);
});
