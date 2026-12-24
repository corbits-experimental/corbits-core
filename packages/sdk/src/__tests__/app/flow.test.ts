// What a workflow may do, and which mistake of its author is found.
import { expect, test } from "bun:test";
import {
  Failed,
  isFailed,
  run,
  runtime,
  tool,
  type,
  workflow,
  type Flow,
  type Flowing,
} from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { add, breaks, code, thrown } from "./pieces.ts";

/** What a run of this function ends with. */
const end = (body: (flow: Flow) => Flowing<unknown>): Promise<unknown> =>
  code(
    run(
      workflow({
        name: "bad",
        version: "1",
        uses: [add],
        *run(flow) {
          return yield* body(flow as unknown as Flow);
        },
      }),
    ),
  );
const other = tool({ name: "other", run: () => 1 });

test("a catch keeps no mistake of the author's", async () => {
  const notUsed = await end(function* tries(flow) {
    try {
      yield* flow.call(other, {});
    } catch {
      return "fell back";
    }
    return "went on";
  });
  const forgotten = await end(function* tries(flow) {
    try {
      flow.call(add, { n: 1 });
      yield* flow.now();
    } catch (error) {
      return isFailed(error);
    }
    return "went on";
  });
  expect([notUsed, forgotten]).toEqual(["not-in-uses", "never-waited-for"]);
});

test("what is made and never waited for is found, whatever it is", async () => {
  const ends = await Promise.all([
    end(function* all(flow) {
      flow.all({ a: flow.call(add, { n: 1 }) });
      yield* flow.now();
    }),
    end(function* race(flow) {
      flow.race({ a: flow.call(add, { n: 1 }) });
      yield* flow.now();
    }),
    end(function* gives(flow) {
      yield* flow.now();
      return flow.call(add, { n: 1 });
    }),
    end(function* deep(flow) {
      yield* flow.now();
      return { in: [flow.now()] };
    }),
    end(function* late(flow) {
      const step = flow.call(add, { n: 1 });
      yield* flow.now();
      return yield* step;
    }),
  ]);
  expect(new Set(ends)).toEqual(new Set(["never-waited-for"]));
});

test("an input that does not fit, an undo that reads what is not there, and a function that does not replay", async () => {
  const bad = await end(function* wrong(flow) {
    return yield* flow.call(add, { n: "1" as never });
  });
  const undo = await end(function* wrong(flow) {
    return yield* flow.call(
      add,
      { n: 1 },
      {
        undo: (gave) =>
          flow.call(add, { n: (gave as unknown as { n: number }).n }),
      },
    );
  });
  const dice = await end(function* wrong(flow) {
    yield* flow.call(add, { n: Math.random() });
    return yield* flow.call(add, { n: 1 });
  });
  expect([bad, undo, dice]).toEqual([
    "invalid-arguments",
    "threw",
    "does-not-replay",
  ]);
});

const make = (): unknown =>
  workflow({
    name: "myOrder",
    version: "1",
    *run(flow) {
      yield* flow.now();
    },
  });
expect(thrown(make)).toContain("lowercase");
test("a name no log could hold", () => {});

const some = (tolerate: number) =>
  workflow({
    name: "w",
    version: "1",
    uses: [breaks],
    *run(flow) {
      return yield* flow.all(
        [1, 2, 3, 4].map((n) => flow.call(breaks, { n })),
        { tolerate, concurrency: 1 },
      );
    },
  });
expect(await run(some(2))).toEqual([null, 2, null, 4]);
test("as many may fail as tolerate says, one more fails the whole at once", async () => {
  await using app = runtime();
  const one = await app.start(some(1));
  expect(await code(one.output())).toBe("odd");
  expect(await one.calls(breaks)).toHaveLength(3);
});

test("a deadline two levels down ends the parent, in the plain runtime", async () => {
  const inner = workflow({
    name: "inner",
    version: "1",
    *run(flow) {
      const first = yield* flow.race({
        person: flow.approve("plan"),
        late: flow.sleep("200ms"),
      });
      if (first.winner === "late") {
        throw new Failed({ code: "nobody-answered", message: "late" });
      }
    },
  });
  const outer = workflow({
    name: "outer",
    version: "1",
    uses: [inner],
    *run(flow) {
      yield* flow.child(inner, null);
    },
  });
  expect(await code(run(outer))).toBe("waits");
  await using app = runtime();
  expect(await code((await app.start(outer)).output())).toBe("nobody-answered");
});

test("a time limit passes while the call is at work", async () => {
  const slow = tool({
    name: "slow",
    run: async () => {
      await Bun.sleep(400);
      return 1;
    },
  });
  const w = workflow({
    name: "w",
    version: "1",
    uses: [slow],
    *run(flow) {
      return yield* flow.call(slow, {}, { timeout: "30ms" });
    },
  });
  expect(await code(run(w))).toBe("timeout");
});

test("stop undoes, cancel does not", async () => {
  const done: string[] = [];
  const word = type({ n: "number" });
  const put = tool({
    name: "put",
    input: word,
    run: ({ n }) => void done.push(`put ${n}`),
  });
  const take = tool({
    name: "take",
    input: word,
    run: ({ n }) => void done.push(`take ${n}`),
  });
  const w = workflow({
    name: "w",
    version: "1",
    uses: [put, take],
    *run(flow) {
      const undo = () => flow.call(take, { n: 1 });
      yield* flow.call(put, { n: 1 }, { undo });
      yield* flow.approve("go");
    },
  });
  const heard: string[] = [];
  await using app = testRuntime({ onWarning: (m) => heard.push(m) });
  const one = await app.start(w);
  await one.gate("go");
  await one.stop("changed our mind");
  expect(await code(one.output())).toBe("stopped");
  const two = await app.start(w);
  await two.gate("go");
  await two.cancel("off");
  expect(await code(two.output())).toBe("cancelled");
  expect(done).toEqual(["put 1", "take 1", "put 1"]);
  // A crash in the middle of an undo has it done again, whatever its tool says.
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("take is used as an undo");
});
