// An agent's hash is of what its author gave: whatever of that is another makes another agent.
import { expect, test } from "bun:test";
import { defineAgent } from "../../internal/lower.ts";
import { agent, runtime, tool, type, type Tool } from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { bank, thrown } from "./pieces.ts";

const NOTHING = undefined;
type Spec = Parameters<typeof agent>[0];
const of = (more: Partial<Spec> = {}): string | undefined =>
  agent({ name: "one", instructions: "x", ...more } as Spec).hash;
const asks = (
  approve?: Parameters<typeof tool>[0]["approve"],
): Partial<Spec> => ({
  tools: [
    tool({
      name: "pay",
      run: () => 1,
      ...(approve === undefined ? {} : { approve }),
    }) as Tool,
  ],
});

test("agents that differ in one seam, budget, output, function or approve have different hashes", () => {
  const all: Partial<Spec>[] = [
    {},
    { instructions: "y" },
    { instructions: () => "x" },
    { instructions: () => "y" },
    { config: 1 },
    { config: 2 },
    { config: 1, before: () => NOTHING },
    { before: () => NOTHING },
    { before: () => ({ show: "a" }) },
    { after: () => NOTHING },
    { after: () => ({ show: "a" }) },
    { show: () => NOTHING },
    { show: () => false },
    { limits: { tokensPerRun: 1 } },
    { limits: { tokensPerRun: 2 } },
    { limits: { turnsPerReply: 1 } },
    { output: type({ a: "string" }) },
    { output: type({ a: "number" }) },
    { model: { sourceId: "a" } },
    { model: { sourceId: "b" } },
    { model: () => ({ sourceId: "a" }) },
    { model: () => ({ sourceId: "b" }) },
    { inference: { maxTokens: 1 } },
    { inference: () => ({ maxTokens: 1 }) },
    { conversation: true },
    { tools: "port" },
    asks(),
    asks(true),
    asks("Look first."),
    asks("Look twice."),
    asks(() => true),
    asks(() => false),
  ];
  const hashes = all.map((more) => of(more));
  expect(new Set(hashes).size).toBe(all.length);
  expect(all.map((more) => of(more))).toEqual(hashes);
});

test("an agent of text and data alone has the hash of the definition below it", () => {
  const below = defineAgent({ id: "one", systemPrompt: "x", tools: [] });
  expect(of()).toBe(below.hash!);
});

test("two agents that differ only in whom a tool asks stand in one runtime", async () => {
  const [strict, loose] = [asks(true), asks()].map((more) =>
    agent({ name: "one", instructions: "x", ...more } as Spec),
  );
  await using app = runtime({ uses: [strict!, loose!] });
  expect(app.operator).toBeDefined();
});

test("every function of an agent is given the config as it was written", async () => {
  const seen: unknown[] = [];
  const asked: string[] = [];
  const see =
    <T>(name: string, gave: T) =>
    ({ config: given }: { readonly config: unknown }): T => {
      asked.push(name);
      seen.push(given);
      return gave;
    };
  const config = { tone: "calm" };
  const one = agent({
    name: "one",
    config,
    instructions: see("instructions", "x"),
    model: see("model", { sourceId: "a" }),
    inference: see("inference", {}),
    before: see("before", NOTHING),
    after: see("after", NOTHING),
    show: see("show", NOTHING),
    conversation: true,
  });
  await using app = testRuntime({ replies: ["Hello.", "Bye."] });
  const chat = app.chat(one);
  await chat.send("x");
  await chat.send("y");
  expect(new Set(asked)).toEqual(
    new Set(["instructions", "model", "inference", "before", "after", "show"]),
  );
  expect(seen.every((given) => given === config)).toBe(true);
});

const said = (config: unknown): string =>
  thrown(() => of({ config } as Partial<Spec>));
const limited = (turnsPerReply: number): string =>
  thrown(() => of({ limits: { turnsPerReply } }));

test("a config whose content the hash could not tell apart is refused, naming the agent and the field", () => {
  const ring: Record<string, unknown> = { a: 1 };
  ring["inner"] = [ring];
  const why =
    "and the agent's hash cannot tell what is in it: give text, numbers, lists and objects";
  expect(said(ring)).toBe(`agent one: config.inner.0 holds itself, ${why}`);
  expect(said({ keys: new Map([["a", 1]]) })).toBe(
    `agent one: config.keys is a Map, ${why}`,
  );
  expect(said(new Set([1]))).toBe(`agent one: config is a Set, ${why}`);
  expect(said({ since: new Date(0) })).toContain("config.since is a Date");
  expect(said({ n: 1n })).toContain("config.n is a bigint");
  // The same thing in two places is no ring, and a tool of a module is known by its name.
  const twice = { a: 1 };
  const kept = { one: twice, two: twice, fn: () => 1, op: bank.inputs.paid };
  expect(said({ ...kept, none: undefined })).toBe("");
});

test("a limit is refused under the name its author gave it", () => {
  expect(limited(0)).toBe(
    "agent one: limits.turnsPerReply must be a positive integer, got 0",
  );
  expect(limited(1.5)).toContain("limits.turnsPerReply");
  expect(limited(3)).toBe("");
});
