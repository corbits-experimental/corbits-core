// What a tool gave is data, whatever it looks like; only `content(..)` means blocks.
import { expect, test } from "bun:test";
import { agent, content, ofKind, tool, type } from "../../index.ts";
import { calls, says, testRuntime } from "../../testing.ts";
import { add, thrown } from "./pieces.ts";

const block = { type: "text" as const, text: "a cat" };

test("data is never refused for how it looks; the older shapes are told of once per tool", async () => {
  const pic = tool({ name: "pic", run: () => content([block]) });
  const list = tool({ name: "list", run: () => [block] });
  const old = tool({
    name: "old",
    run: () => ({ content: "no", isError: true }),
  });
  const page = tool({
    name: "page",
    output: type({ content: "string" }),
    run: () => ({ content: "a page" }),
  });
  const empty = tool({ name: "empty", run: () => ({ error: null, rows: 0 }) });
  const heard: string[] = [];
  const all = [pic, list, old, page, empty, list, old].map((t) => t.calls({}));
  await using app = testRuntime({
    onWarning: (m) => heard.push(m),
    replies: [says("", { calls: all }), "ok"],
  });
  const tools = [pic, list, old, page, empty];
  const run = await app.start(
    agent({ name: "p", instructions: "x", tools }),
    "x",
  );
  await run.output();
  const gave = await run.calls();
  expect(gave.filter((c) => c.error)).toEqual([]);
  expect(gave).toHaveLength(7);
  expect((await run.calls(list))[0]?.output).toEqual([block]);
  expect((await run.calls(old))[0]?.output).toEqual({
    content: "no",
    isError: true,
  });
  expect(heard).toHaveLength(2);
  expect(heard.join("\n")).toContain("return content([..])");
  expect(heard.join("\n")).toContain("throw new Failed");
});

test("no reply of a model is guessed from its keys", async () => {
  const coded = agent({
    name: "coded",
    instructions: "x",
    output: type({ message: "string", code: "string" }),
  });
  const boxed = agent({
    name: "boxed",
    instructions: "x",
    output: type({ content: "string" }),
  });
  const replies = [{ message: "hi", code: "A1" }, { content: "hi" }];
  await using app = testRuntime({ replies });
  expect(await (await app.start(coded, "x")).output()).toEqual({
    message: "hi",
    code: "A1",
  });
  const boxedRun = await app.start(boxed, "x");
  expect(await boxedRun.output()).toEqual({ content: "hi" });
});

test("a script: a call by name, two calls that think and cost, and the older turn refused", async () => {
  const lead = agent({ name: "lead", instructions: "x", tools: [add] });
  const twice = says("", {
    calls: [add.calls({ n: 1 }), calls("add", { n: 2 })],
    thinking: "Two.",
    usage: { input: 990 },
  });
  await using app = testRuntime({
    now: "2030-01-01T00:00:00Z",
    replies: ({ turns }) => (turns.length === 1 ? twice : "done"),
  });
  const run = await app.start(lead, "x");
  expect(await run.output()).toBe("done");
  expect((await run.calls(add)).map((c) => c.output)).toEqual([2, 3]);
  expect((await run.state()).usage.bySource[0]?.usage.input).toBe(1000);
  const turns = ofKind(await run.log(), "turn.appended");
  expect(turns.every((e) => e.data.turn.at.startsWith("2030"))).toBe(true);
  const old = thrown(() => testRuntime({ replies: [calls("add").turn] }));
  expect(old).toContain("write tool.calls(..)");
});
