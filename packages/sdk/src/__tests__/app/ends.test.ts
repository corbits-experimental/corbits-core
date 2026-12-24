// How a workflow's function ends: by a `yield` without its star, and what `finally` hears of it.
import { expect, test } from "bun:test";
import {
  tool,
  workflow,
  type Flow,
  type Flowing,
  type Run,
} from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { add } from "./pieces.ts";

type Body = (flow: Flow<typeof add>) => Flowing<unknown>;
async function why(body: Body): Promise<string> {
  const it = workflow({
    name: "stars",
    version: "1",
    uses: [add],
    *run(flow) {
      return yield* body(flow);
    },
  });
  await using app = testRuntime();
  const { error } = await (await app.start(it)).settled();
  return `${error?.code}: ${error?.message}`;
}
const noStar: Body = function* noStar(flow) {
  yield flow.call(add, { n: 1 }) as never;
};

test("a yield without its star says so, and names the step", async () => {
  const ends = await Promise.all([
    why(noStar),
    why(function* beside(flow) {
      yield* flow.all([flow.sleep("1h"), noStar(flow)]);
    }),
    why(function* caught(flow) {
      try {
        yield flow.call(add, { n: 1 }) as never;
      } catch {
        return "went on";
      } finally {
        yield* flow.now();
      }
      return 1;
    }),
  ]);
  expect(new Set(ends)).toEqual(
    new Set([
      'never-waited-for: "add" was made and is not waited for: write yield* before it, or give it to flow.all',
    ]),
  );
  const unnamed = await why(function* calls(flow) {
    const [helping] = [noStar].map((body) => body(flow));
    yield helping as never;
  });
  expect(unnamed).toContain("write yield* before a step and before a helper");
});

const heard: string[] = [];
const back = tool({
  name: "back",
  idempotent: true,
  run: () => heard.push("undo"),
});
const waits = workflow({
  name: "waits",
  version: "1",
  uses: [add, back],
  *run(flow) {
    try {
      const undo = { undo: () => flow.call(back, {}) };
      yield* flow.call(add, { n: 1 }, undo);
      yield* flow.ask("go");
    } finally {
      heard.push("finally");
    }
  },
});
async function hearing(
  how: (run: Run<unknown>) => Promise<unknown>,
): Promise<string> {
  heard.length = 0;
  const app = testRuntime();
  const run = await app.start(waits);
  await run.gate("go");
  await how(run);
  await app[Symbol.asyncDispose]();
  return heard.join(" ");
}

test("finally runs at the function's own end, and not where the run is ended from outside", async () => {
  const answered = await hearing(async (run) => {
    await (await run.gate("go")).answer(1);
    await run.output();
  });
  const stopped = await hearing(async (run) => {
    await run.stop("x");
    await run.settled();
  });
  const cancelled = await hearing(async (run) => {
    await run.cancel("x");
    await run.settled();
  });
  const closed = await hearing(() => Promise.resolve());
  expect({ answered, stopped, cancelled, closed }).toEqual({
    answered: "finally",
    stopped: "undo",
    cancelled: "",
    closed: "",
  });
});

test("the loser of a race runs its finally, and no step in it", async () => {
  const said: string[] = [];
  const it = workflow({
    name: "races",
    version: "1",
    *run(flow) {
      const slow = (function* slow() {
        try {
          yield* flow.ask("never");
        } finally {
          said.push("let go");
          yield* flow.now();
          said.push("a step in it");
        }
      })();
      return (yield* flow.race({ slow, quick: flow.now() })).winner;
    },
  });
  await using app = testRuntime();
  expect(await (await app.start(it)).output()).toBe("quick");
  expect(said).toEqual(["let go"]);
});
