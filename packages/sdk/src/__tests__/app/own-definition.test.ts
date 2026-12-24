// What a run may use is what its own definition holds: two of one name and hash never answer for each other.
import { expect, test } from "bun:test";
import {
  agent,
  isFailed,
  memory,
  runtime,
  tool,
  type,
  workflow,
  type Model,
  type Workflow,
} from "../../index.ts";
import { scripted, testRuntime } from "../../testing.ts";

const code = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    return { gave: await p };
  } catch (error) {
    return isFailed(error) ? error.code : error;
  }
};
const sayer = (word: string): Workflow<null, string, "greet"> => {
  const say = tool({ name: "say", run: () => word });
  return workflow({
    name: "greet",
    version: "1",
    uses: [say],
    *run(flow) {
      yield* flow.approve("go");
      return yield* flow.call(say, {});
    },
  });
};
const named = (key: string): Model => ({
  source: { sourceId: "same", model: "same" },
  open: scripted([key, key]),
});

test("two workflows of one name and version, one runtime: each calls its own tool", async () => {
  await using app = runtime();
  const [a, b] = [sayer("ann"), sayer("bob")];
  expect(a.hash).toBe(b.hash);
  const [one, two] = await Promise.all([app.start(a), app.start(b)]);
  await (await one.gate("go")).approve();
  await (await two.gate("go")).approve();
  expect([await one.output(), await two.output()]).toEqual(["ann", "bob"]);
});

test("a run in the store that two could serve is refused with both ways out", async () => {
  const stores = memory();
  const [a, b] = [sayer("ann"), sayer("bob")];
  const id = await (async () => {
    await using app = runtime({ stores });
    const run = await app.start(a);
    await run.gate("go");
    return run.id;
  })();
  expect(() => runtime({ stores, uses: [a, b] })).toThrow(
    "two different definitions of greet",
  );
  await using app = runtime({ stores });
  expect(await code(app.open(id).settled())).toBe("unresolved");
  const run = app.open(b, id);
  await (await run.gate("go")).approve();
  expect(await run.output()).toBe("bob");
});

const over = (child: Workflow<null, string>, name: string): Workflow =>
  workflow({
    name,
    version: "1",
    uses: [child],
    *run(flow) {
      return yield* flow.child(child, null);
    },
  });
test("two parents whose children have one name and hash keep their own", async () => {
  await using app = runtime({
    uses: [over(sayer("ann"), "first"), over(sayer("bob"), "second")],
  });
  const gave = await Promise.all(
    ["ann", "bob"].map(async (word, i) => {
      const parent = over(sayer(word), i === 0 ? "first" : "second");
      const run = await app.start(parent as Workflow<null, string>);
      await (await run.gate("go")).approve();
      return run.output();
    }),
  );
  expect(gave).toEqual(["ann", "bob"]);
});

test("one definition that starts two of one name and hash is refused before a run", async () => {
  const both = workflow({
    name: "both",
    version: "1",
    uses: [sayer("ann"), sayer("bob")],
    *run(flow) {
      yield* flow.now();
    },
  });
  await using app = runtime();
  expect(await code(app.start(both))).toBe("two-definitions");
});

const one = (key: string) =>
  agent({ name: "one", instructions: "x", model: named(key) });
test("two agents alike but for the key of their model ask each their own", async () => {
  await using app = runtime();
  const [a, b] = [one("ann"), one("bob")];
  expect(a.hash).toBe(b.hash);
  const runs = await Promise.all([app.start(a, "x"), app.start(b, "x")]);
  expect(await Promise.all(runs.map((run) => run.output()))).toEqual([
    "ann",
    "bob",
  ]);
});

const pay = (limit: number) =>
  tool({
    name: "pay",
    input: type({ cents: "number" }),
    approve: ({ cents }) => cents > limit,
    run: ({ cents }) => cents,
  });
const [strict, loose] = [pay(10), pay(1000)];
const paying = (t: typeof strict) =>
  agent({ name: "clerk", instructions: "x", tools: [t] });
test("an approval is asked by the rule of the run's own tool", async () => {
  const reply = strict.calls({ cents: 100 });
  await using app = testRuntime({
    replies: ({ turns }) => (turns.length === 1 ? reply : "paid"),
  });
  const [asked, free] = await Promise.all([
    app.start(paying(strict), "x"),
    app.start(paying(loose), "x"),
  ]);
  expect((await asked.settled()).gates).toHaveLength(1);
  expect(await free.output()).toBe("paid");
});

test("a copy of a tool that asks still asks, and runs once it is approved", async () => {
  const wipe = tool({ name: "wipe", approve: true, run: () => "gone" });
  const copy = { ...wipe, description: "Wipes it all." };
  const clerk = agent({ name: "clerk", instructions: "x", tools: [copy] });
  await using app = testRuntime({ replies: [wipe.calls({}), "done"] });
  const run = await app.start(clerk, "x");
  await (await run.gate("wipe")).approve();
  expect(await run.output()).toBe("done");
  expect((await run.calls(wipe))[0]?.output).toBe("gone");
});
