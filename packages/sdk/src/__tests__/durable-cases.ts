// A random durable run, driven to its end or for so many causes. What it was
// given and what it answered have the shape of a `durable.run` row, so
// another engine can be asked the same.

import {
  Run,
  type Deployed,
  type Fed,
  type RunGiven,
} from "../internal/conformance/subjects-durable.ts";
import { wrongInAll, wrongNow, wrongUnread } from "./durable-laws.ts";
import { program } from "./durable-programs.ts";
import { spoiled } from "./durable-spoiled.ts";
import { carried, next } from "./durable-world.ts";
import { Dice } from "./random.ts";

const MOST_CAUSES = 45;

// Whether the function stays the same under the run, a deployment may change
// it, or the run takes over a log some records of which cannot be read.
export type Mode = "same" | "changed" | "unread";

// The same run by an engine that keeps no function between two decisions: a
// director made anew before each has none.
function replayed({ feed, ...given }: RunGiven): Run["log"] {
  const run = new Run({ ...given, feed });
  run.start();
  let deploy: Deployed = { hash: "h1", program: given.program };
  for (const fed of feed) {
    if ("deploy" in fed) ({ deploy } = fed);
    run.feed({ deploy });
    run.feed(fed);
  }
  return run.log;
}

export interface DurableCase {
  readonly given: RunGiven;
  readonly answer: ReturnType<Run["answer"]>;
  // What does not hold of the run that must hold of every run.
  readonly wrong: readonly string[];
}

const isOver = (run: Run): boolean => run.state().status.status !== "running";

const hasInput = (run: Run, fed: Fed): boolean =>
  "input" in fed && run.state().inputIds.has(fed.input.data.inputId);

// The children begun since `before` that the code deployed does not hold.
function notHeld(run: Run, before: number, { directors }: Held): string[] {
  if (directors === undefined) return [];
  return run.log
    .slice(before)
    .flatMap((e) => (e.kind === "child.spawned" ? [e.data.directorRef] : []))
    .filter((ref) => !directors.includes(ref))
    .map((ref) => `a child of ${ref}, which is not carried`);
}
type Held = Pick<RunGiven, "directors">;

// Tells a run what comes to it until it is over, and what is wrong of it.
function drive(
  dice: Dice,
  run: Run,
  given: RunGiven & { readonly feed: Fed[] },
  mode: Mode,
): Set<string> {
  const { feed } = given;
  const wrong = new Set<string>();
  const isChanged = mode !== "same";
  let held: Held = given;
  try {
    run.start();
    while (!isOver(run) && feed.length < MOST_CAUSES) {
      const fed = next(dice, run, feed, { program: given.program, isChanged });
      const before = run.log.length;
      const isAgain = hasInput(run, fed);
      feed.push(fed);
      run.feed(fed);
      if ("deploy" in fed) held = { ...given, ...fed.deploy };
      if (isAgain && run.log.length > before) wrong.add("an input told twice");
      const now = mode === "unread" ? [] : wrongNow(run);
      for (const one of [...now, ...notHeld(run, before, held)]) wrong.add(one);
    }
  } catch (error) {
    // An event that does not parse, or is no legal transition.
    wrong.add(String(error));
  }
  return wrong;
}

function givenBy(dice: Dice): RunGiven & { readonly feed: Fed[] } {
  return {
    program: program(dice),
    ...(dice.may(0.7) ? { modules: ["payments"] } : carried(dice)),
    clock: "2026-11-24T10:00:00.000Z",
    payload: 1,
    feed: [],
  };
}

export function durableCase(seed: number, mode: Mode): DurableCase {
  const dice = new Dice(seed);
  const first = givenBy(dice);
  let given = first;
  let lost: readonly string[] = [];
  if (mode === "unread") {
    const run = new Run(first);
    drive(dice, run, first, "changed");
    const { log, unread } = spoiled(dice, run.log);
    given = { ...first, log, feed: [] };
    lost = unread;
  }
  const run = new Run(given);
  const wrong = drive(dice, run, given, mode);
  const all =
    mode === "unread"
      ? wrongUnread(run, given.log!.length, lost)
      : wrongInAll(run, mode === "changed");
  for (const one of all) wrong.add(one);
  if (wrong.size === 0 && !Bun.deepEquals(replayed(given), run.log)) {
    wrong.add("run from its start it writes another log");
  }
  return { given, answer: run.answer(), wrong: [...wrong] };
}
