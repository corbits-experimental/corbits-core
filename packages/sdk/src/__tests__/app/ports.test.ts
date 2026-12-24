// Rules, ports and secrets that a runtime is given.
import { expect, test } from "bun:test";
import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createToolsFromHandlers } from "@corbits-experimental/core-adapter-kit";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import type { Access } from "@corbits-experimental/core-protocol";
import { agent, runtime, tool, type, workflow } from "../../index.ts";
import { scripted, testRuntime, type TestOptions } from "../../testing.ts";

const refund = tool({
  name: "refund",
  description: "Refund.",
  input: type({ euros: "number" }),
  run: ({ euros }) => `gave ${euros}`,
});
const clerk = agent({ name: "clerk", instructions: "x", tools: [refund] });
const open = agent({ name: "open", instructions: "x", tools: "port" });
const rule = (name: string): Access =>
  createAccessStatic({
    rules: [
      { action: `tool:${name}`, resource: "*", decision: "ask" },
      allowAll,
    ],
  });
const port = (name: string): TestOptions => {
  const tools = [tool({ name, run: () => null })];
  return { adapters: { tools: createToolsFromHandlers({ tools }) } };
};

/** What is said of a rule for `name`: while two runs are there, and in all. */
async function heardOf(
  name: string,
  more: TestOptions = {},
): Promise<{ early: number; all: readonly string[] }> {
  const all: string[] = [];
  const app = testRuntime({
    access: rule(name),
    onWarning: (m) => all.push(m),
    replies: ["a", "b"],
    ...more,
  });
  await (await app.start(clerk, "x")).output();
  await (await app.start(clerk, "x")).output();
  const early = all.length;
  await app[Symbol.asyncDispose]();
  return { early, all };
}

test("a rule that names a tool nobody carries: a close name at once, any other at the end", async () => {
  const near = await heardOf("refnud");
  expect(near).toEqual({
    early: 1,
    all: [
      "access: a rule names tool:refnud, and no tool here is called refnud, so it never applies: did you mean tool:refund?",
    ],
  });
  const far = await heardOf("wire_money");
  expect([far.early, far.all.length]).toEqual([0, 1]);
  const known = await Promise.all([heardOf("refund"), heardOf("*")]);
  expect(known.flatMap((k) => k.all)).toEqual([]);
});

test("with a tools port, what it lists is heard before a name is called unknown", async () => {
  const listed = await heardOf("wire_money", port("wire_money"));
  expect(listed.early).toBe(0);
  expect((await heardOf("refnud", port("other"))).early).toBe(1);
});

test("the tools of a port are offered to an agent that takes them, and so are the runtime's", async () => {
  const tools = createToolsFromHandlers({ tools: [refund] });
  const gave = async (given: TestOptions): Promise<unknown> => {
    const replies = [refund.calls({ euros: 5 }), "done"];
    await using app = testRuntime({ ...given, replies });
    const one = await app.start(open, "x");
    await one.output();
    return (await one.calls(refund))[0]?.output;
  };
  expect(await gave({ adapters: { tools } })).toBe("gave 5");
  expect(await gave({ tools: [refund] })).toBe("gave 5");
});

test("a tool given to the runtime asks for approval as any does", async () => {
  const careful = tool({ name: "careful", approve: "Sure?", run: () => "ok" });
  await using app = testRuntime({
    tools: [careful],
    replies: [careful.calls({}), "done"],
  });
  const run = await app.start(open, "x");
  const gate = await run.gate();
  expect(gate.reason).toBe("Sure?");
  await gate.approve();
  expect(await run.output()).toBe("done");
});

test("a secret, in a sandbox", async () => {
  const key = tool({
    name: "key",
    run: (_, { credential }) => credential("apiKey") ?? "no key",
  });
  const a = agent({
    name: "a",
    instructions: "x",
    tools: [key],
    isolation: { credentials: { apiKey: "the-key" } },
  });
  await using app = testRuntime({
    secrets: { "the-key": "sk-1" },
    replies: [key.calls({}), "ok"],
  });
  const one = await app.start(a, "x");
  await one.output();
  expect((await one.calls(key))[0]?.output).toBe("sk-1");
});

test("secrets beside a secrets port are refused, not left unread", () => {
  const secrets = createSecretsMemory({
    crypto: createCryptoWebcrypto(),
    entries: {},
  });
  expect(() =>
    runtime({ secrets: { "the-key": "sk-1" }, adapters: { secrets } }),
  ).toThrow("give secrets or adapters.secrets, not both");
});

test("what only an operator does", async () => {
  await using app = runtime({
    erasable: true,
    inference: scripted(["hello"]),
  });
  const one = await app.start(clerk, "secret words");
  await one.output();
  await app.operator.erase(one.id);
  expect(JSON.stringify(await app.operator.events(one.id))).not.toContain(
    "secret words",
  );
});

test("once it is closed, nothing can be put into a run, and it can still be read", async () => {
  const app = runtime({ inference: scripted(["hello"]) });
  const { operator } = app;
  const { id } = await app.start(clerk, "x");
  await operator.run(id);
  await app[Symbol.asyncDispose]();
  const gate = { runId: id, gateId: "g" };
  const data = { inputId: "i", message: { content: "more" } };
  const writes = {
    start: () => operator.start(clerk, { input: "x" }),
    fork: () => operator.fork(id, { through: 1 }),
    send: () => operator.send(id, "more"),
    cancel: () => operator.cancel(id, { reason: "no" }),
    answer: () => operator.answer(gate, { decision: "approved" }),
    push: () => operator.push(id, { kind: "input.message", data }),
  };
  const said = Object.entries(writes).map(([call, write]) =>
    expect(write()).rejects.toMatchObject({
      code: "closed",
      message: `the runtime is closed, and ${call} would reach nobody`,
    }),
  );
  await Promise.all(said);
  expect((await operator.state(id)).status.status).toBe("completed");
});

test("ids makes the id of a run that is given none, and of what is in it", async () => {
  const greet = workflow({
    name: "greet",
    version: "1",
    *run(flow) {
      yield* flow.now();
      return "hi";
    },
  });
  let last = 0;
  const ids = (): string => `id-${String((last += 1))}`;
  await using app = runtime({ ids, inference: scripted(["hello"]) });
  const run = await app.start(greet);
  expect(run.id).toBe("id-1");
  await run.output();
  expect((await run.log())[0]?.id).toBe("id-2");
  expect(await app.operator.start(greet)).toBe(`id-${String(last - 1)}`);
  expect((await app.start(greet, null, { runId: "mine" })).id).toBe("mine");
  const talker = agent({
    name: "talker",
    instructions: "x",
    conversation: true,
  });
  const chat = app.chat(talker);
  expect(chat.id).toMatch(/^id-/u);
  expect(await chat.send("x")).toBe("hello");
});
