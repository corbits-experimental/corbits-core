// A gate is found by its name, takes any JSON, and what was said at it is read as it was given.
import { expect, test } from "bun:test";
import {
  agent,
  content,
  isFailed,
  pending,
  runtime,
  tool,
  type,
  workflow,
} from "../../index.ts";
import { calls, says, testRuntime } from "../../testing.ts";
import { bank, code, paid, thrown } from "./pieces.ts";

const which = tool({ name: "which", run: () => pending("Which?") });
const picker = agent({ name: "picker", instructions: "x", tools: [which] });
const text = { type: "text" as const, text: "blue" };

test("any JSON is an answer, to a tool's question and to a workflow's", async () => {
  const asks = workflow({
    name: "asks",
    version: "1",
    *run(flow) {
      return yield* flow.ask("which");
    },
  });
  const heard: string[] = [];
  const given = ["blue", ["a", "b"], 7, false, null, { value: 1 }, [text]];
  const saidOf = async (one: unknown): Promise<unknown[]> => {
    await using app = testRuntime({
      replies: [which.calls({}), "done"],
      onWarning: (m) => heard.push(m),
    });
    const byModel = await app.start(picker, "x");
    await (await byModel.gate("which")).answer(one);
    await byModel.output();
    const byFlow = await app.start(asks);
    await (await byFlow.gate("which")).answer(one);
    return [(await byModel.calls(which))[0]?.output, await byFlow.output()];
  };
  const said = await Promise.all(given.map((one) => saidOf(one)));
  expect(said).toEqual(given.map((one) => [one, one]));
  expect(heard).toHaveLength(2);
  expect(heard[0]).toContain("content([..])");
  await using app = testRuntime({ replies: [which.calls({}), "done"] });
  const run = await app.start(picker, "x");
  await (await run.gate()).answer(content([text]));
  await run.output();
  const { turn } = (await run.state()).conversation.at(-2) ?? {};
  expect(JSON.stringify(turn)).toContain('"content":[{"type":"text"');
});

test("an answer that does not fit is asked for again, with what was wrong", async () => {
  const asks = workflow({
    name: "asks",
    version: "1",
    *run(flow) {
      return yield* flow.ask("wrap", "?", {
        output: type({ wrap: "boolean" }),
      });
    },
  });
  await using app = testRuntime();
  const run = await app.start(asks);
  await (await run.gate("wrap")).answer({ wrap: "maybe" });
  const again = await run.gate("wrap");
  expect([again.name, again.request]).toEqual(["wrap-2", "?"]);
  expect(again.reason).toContain("wrap must be boolean");
  await again.answer({ wrap: true });
  expect(await run.output()).toEqual({ wrap: true });
});

test("a second answer is refused, and the test ends all the same", async () => {
  const asks = workflow({
    name: "asks",
    version: "1",
    *run(flow) {
      yield* flow.approve("go");
      return yield* flow.approve("go");
    },
  });
  const app = testRuntime();
  const run = await app.start(asks);
  const gate = await run.gate("go");
  await gate.approve();
  expect(await code(gate.approve())).toBe("not-found");
  const next = await run.gate("go");
  expect(next.name).toBe("go-2");
  expect(await code(app[Symbol.asyncDispose]())).toEqual({ gave: undefined });
});

test("calls: an agent as a tool gives its reply or its failure, and a plain throw has a code", async () => {
  const inner = agent({ name: "inner", description: "i", instructions: "x" });
  const strict = agent({
    name: "strict",
    description: "i",
    instructions: "x",
    output: type({ a: "string" }),
    limits: { turnsPerReply: 1 },
  });
  const plain = tool({
    name: "plain",
    run: () => {
      throw new Error("no paper");
    },
  });
  const outer = agent({
    name: "outer",
    instructions: "x",
    tools: [inner, strict, plain],
  });
  await using app = testRuntime({
    replies: [
      calls("inner", { task: "t" }),
      "found it",
      calls("strict", { task: "u" }),
      "no json",
      plain.calls({}),
      "done",
    ],
  });
  const run = await app.start(outer, "x");
  await run.output();
  const told = (await run.calls()).map((c) => c.error?.code ?? c.output);
  expect(told).toEqual(["found it", "invalid-output", "tool-error"]);
});

test("a JSON Schema is shown as it stands, and refuses nothing", async () => {
  const schema = {
    type: "object",
    properties: { seconds: { type: "number", description: "How long." } },
    required: ["seconds"],
  } as const;
  const wait = tool({
    name: "wait",
    input: schema,
    run: ({ seconds }) => {
      if (seconds === undefined) throw new Error("Your call was cut off.");
      return Number(seconds);
    },
  });
  expect(wait.inputSchema).toBe(schema);
  const shown: unknown[] = [];
  const asked = [wait.calls({ seconds: "5" }), wait.calls()];
  await using app = testRuntime({
    replies: ({ tools, turns }) => {
      shown.push(tools?.[0]?.inputSchema);
      return turns.length === 1 ? says("", { calls: asked }) : "done";
    },
  });
  const run = await app.start(
    agent({ name: "waits", instructions: "x", tools: [wait] }),
    "x",
  );
  await run.output();
  expect(shown[0]).toEqual(schema);
  const gave = (await run.calls()).map((c) => c.error?.message ?? c.output);
  expect(gave).toEqual([5, "Your call was cut off."]);
  const input = { properties: {} } as never;
  expect(thrown(() => tool({ name: "w", input, run: () => 1 }))).toContain(
    'type: "object"',
  );
});

test("a webhook that does not wait, twice, and an erased run", async () => {
  const waits = workflow({
    name: "waits",
    version: "1",
    uses: [bank],
    *run(flow) {
      return yield* flow.receive(bank.inputs.paid);
    },
  });
  await using app = runtime({ erasable: true });
  const run = await app.start(waits);
  await run.push(paid("a"), { wait: false });
  await run.push(paid("a"), { wait: false });
  expect(await run.output()).toEqual({ of: "a" });
  await app.operator.erase(run.id);
  expect(await code(run.output())).toBe("erased");
  expect(await code(run.calls())).toBe("erased");
  expect((await run.log()).length).toBeGreaterThan(3);
});

const both = (uses: readonly never[]) => (): unknown =>
  workflow({
    name: "both",
    version: "1",
    uses,
    *run(flow) {
      yield* flow.now();
    },
  });

test("two tools of one name are refused, and a failure is told as JSON", async () => {
  const [one, two] = [1, 2].map((n) => tool({ name: "same", run: () => n }));
  expect(thrown(both([one, two] as never[]))).toContain("two different tools");
  expect(thrown(both([one, one] as never[]))).toBe("");
  await using app = testRuntime();
  const error = await app
    .open("nobody")
    .state()
    .catch((e: unknown) => e);
  expect(isFailed(error)).toBe(true);
  expect(JSON.parse(JSON.stringify(error))).toMatchObject({
    code: "no-such-run",
  });
});
