// What a wait does where nothing comes: in a test it throws at once, in a runtime it waits and says what for.
import { expect, test } from "bun:test";
import {
  agent,
  isFailed,
  memory,
  runtime,
  tool,
  type,
  workflow,
} from "../../index.ts";
import { scripted, testRuntime } from "../../testing.ts";

const code = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    return { gave: await p };
  } catch (error) {
    return isFailed(error) ? error.code : error;
  }
};
const asks = workflow({
  name: "asks",
  version: "1",
  *run(flow) {
    return yield* flow.approve("go", null, { timeout: "24h" });
  },
});
const quick = <T>(p: Promise<T>): Promise<T | "still waits"> =>
  Promise.race([p, Bun.sleep(400).then(() => "still waits" as const)]);

test("in a test a wait that nothing can end throws, also beside a deadline", async () => {
  await using app = testRuntime();
  const run = await app.start(asks);
  expect(await quick(code(run.output()))).toBe("waits");
  expect(await quick(code(run.gate("nope")))).toBe("no-such-gate");
  await app.pass("25h");
  expect(await code(run.output())).toBe("timeout");
});

test("in a test an output that is waited for while a gate is answered comes", async () => {
  await using app = testRuntime();
  const run = await app.start(asks);
  await run.gate("go");
  const answered = (async () => {
    await (await run.gate("go")).approve();
  })();
  await answered;
  expect(await code(run.output())).toEqual({ gave: {} });
});

test("in a runtime another program may answer: output waits, and says what for", async () => {
  const heard: string[] = [];
  const stores = memory();
  await using here = runtime({ stores, onWarning: (m) => heard.push(m) });
  await using there = runtime({ stores, uses: [asks] });
  const run = await here.start(asks);
  const output = run.output();
  expect(await quick(output)).toBe("still waits");
  await Bun.sleep(3200);
  expect(heard.join("\n")).toContain("go");
  await (await there.open(asks, run.id).gate("go")).approve();
  expect(await output).toEqual({});
}, 20_000);

test("reads after an answer never see the state before it", async () => {
  const pay = tool({
    name: "pay",
    input: type({ cents: "number" }),
    approve: true,
    run: async () => {
      await Bun.sleep(50);
      return "paid";
    },
  });
  const clerk = agent({ name: "clerk", instructions: "x", tools: [pay] });
  await using app = runtime({
    inference: scripted([pay.calls({ cents: 1 }), "done"]),
  });
  const run = await app.start(clerk, "x");
  await (await run.gate("pay")).approve();
  expect(await run.gates()).toEqual([]);
  expect((await run.settled()).status).toBe("completed");
});

test("a run's open gates are read without waiting", async () => {
  const slow = tool({
    name: "slow",
    run: async () => {
      await Bun.sleep(300);
      return 1;
    },
  });
  const both = workflow({
    name: "both",
    version: "1",
    uses: [slow],
    *run(flow) {
      yield* flow.all({ a: flow.call(slow, {}), b: flow.approve("go") });
    },
  });
  await using app = runtime();
  const run = await app.start(both);
  await Bun.sleep(50);
  const began = performance.now();
  expect((await run.gates()).map((g) => g.name)).toEqual(["go"]);
  expect(performance.now() - began).toBeLessThan(200);
});

test("the gates of a run are its children's too", async () => {
  const parent = workflow({
    name: "parent",
    version: "1",
    uses: [asks],
    *run(flow) {
      yield* flow.child(asks, null);
    },
  });
  await using app = runtime();
  const run = await app.start(parent);
  await run.gate("go");
  const [gate] = await run.gates();
  expect([gate?.name, gate?.from]).toEqual(["go", "asks"]);
});
