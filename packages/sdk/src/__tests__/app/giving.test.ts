// What is given to a run: an input twice, a trigger, a chat on another's run, a gate told while its hearer fails.
import { expect, test } from "bun:test";
import {
  agent,
  defineModule,
  Failed,
  isFailed,
  memory,
  runtime,
  tool,
  type,
  workflow,
  type Workflow,
} from "../../index.ts";
import { scripted, testRuntime } from "../../testing.ts";
import { elsewhere } from "./elsewhere.ts";

const code = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    return { gave: await p };
  } catch (error) {
    return isFailed(error) ? error.code : error;
  }
};
const bank = defineModule({
  name: "bank",
  inputs: { paid: type({ of: "string" }) },
});
const waits = workflow({
  name: "waits",
  version: "1",
  uses: [bank],
  *run(flow) {
    const { of } = yield* flow.receive(bank.inputs.paid);
    yield* flow.approve("go");
    return of;
  },
});
const refund = tool({ name: "refund", approve: true, run: () => "back" });
const talker = agent({
  name: "talker",
  instructions: "x",
  tools: [refund],
  conversation: true,
});

test("an input whose id is taken gives back the first event, after a crash too", async () => {
  const stores = memory();
  const paid = bank.inputs.paid({ of: "a" }, { id: "hook-1" });
  const first = runtime({ stores });
  const run = await first.start(waits);
  const [event, again] = await Promise.all([run.push(paid), run.push(paid)]);
  expect(again).toEqual(event);
  await first[Symbol.asyncDispose]();
  await using next = runtime({ stores, uses: [waits] });
  expect((await next.open(run.id).push(paid)).id).toBe(event.id);
});

test("a run started with a trigger keeps what set it off", async () => {
  const w = workflow({
    name: "w",
    version: "1",
    input: type({ n: "number" }),
    *run(flow, { n }) {
      yield* flow.now();
      return n;
    },
  });
  await using app = runtime();
  const run = await app.start(w, undefined, {
    trigger: { type: "webhook", payload: { n: 3 } },
  });
  expect(await run.output()).toBe(3);
  expect((await run.log())[0]?.data).toMatchObject({
    trigger: { type: "webhook" },
  });
});

test("a chat opened on a run of another agent is refused before it is told anything", async () => {
  await using app = testRuntime({ replies: ["hi", "hi"] });
  const chat = app.chat(talker, { runId: "one" });
  await chat.send("x");
  const other = agent({ name: "other", instructions: "x", conversation: true });
  const wrong = app.chat(other, { runId: "one" });
  expect(await code(wrong.send("secret"))).toBe("another-definition");
  expect(JSON.stringify(await chat.run.log())).not.toContain("secret");
});

test("a gate whose hearer failed is told again", async () => {
  await using app = testRuntime({ replies: [refund.calls({}), "bye"] });
  let told = 0;
  const chat = app.chat(talker, {
    runId: "g",
    onGate: async (gate) => {
      told += 1;
      if (told === 1) throw new Error("mail is down");
      await gate.approve();
    },
  });
  expect(await code(chat.send("x"))).toEqual(new Error("mail is down"));
  expect(await chat.send("again")).toBe("bye");
  expect(told).toBe(2);
});

const version = (n: number, previous: readonly Workflow[]): Workflow =>
  workflow({
    name: "v",
    version: String(n),
    previous,
    *run(flow) {
      yield* flow.approve("go");
      return n;
    },
  });
const v1 = version(1, []);
test("previous is read to any depth", async () => {
  const v3 = version(3, [version(2, [v1])]);
  const stores = memory();
  const old = runtime({ stores });
  const run = await old.start(v1 as Workflow<null>);
  await run.gate("go");
  await old[Symbol.asyncDispose]();
  await using app = runtime({ stores, uses: [v3] });
  await (await app.open(run.id).gate("go")).approve();
  expect(await app.open(run.id).output()).toBe(1);
});

test("an error while the list for flow.all is made is that error", async () => {
  const add = tool({ name: "add", run: () => 1 });
  const w = workflow({
    name: "w",
    version: "1",
    uses: [add],
    *run(flow) {
      try {
        yield* flow.all(
          [1, 2].map((n) => {
            if (n === 2) throw new Failed({ code: "mine", message: "mine" });
            return flow.call(add, {});
          }),
        );
        return "all";
      } catch (error) {
        return isFailed(error, "mine") ? "caught" : "other";
      }
    },
  });
  await using app = testRuntime();
  expect(await (await app.start(w)).output()).toBe("caught");
});

test("a plain model is answered by the runtime's own inference", async () => {
  const poet = agent({
    name: "poet",
    instructions: "x",
    model: { sourceId: "ours", model: "small" },
  });
  await using app = runtime({ inference: scripted(["Because."]) });
  const run = await app.start(poet, "why");
  expect(await run.output()).toBe("Because.");
  await using bare = runtime();
  expect(await code((await bare.start(poet, "x")).output())).toBe("no-model");
});

test("one isFailed knows what the operator's calls throw too", async () => {
  await using app = runtime();
  const { operator } = app;
  const thrown = await Promise.all([
    code(operator.state("nobody")),
    code(operator.erase("nobody")),
    code(app.open("nobody").state()),
  ]);
  expect(thrown.every((one) => typeof one === "string")).toBe(true);
});

test("a tool's failure says whether and when to try again", async () => {
  const busy = tool({
    name: "busy",
    run: () => {
      throw new Failed({
        code: "busy",
        message: "busy",
        retryable: true,
        retryAfterMs: 5000,
      });
    },
  });
  const w = workflow({
    name: "w",
    version: "1",
    uses: [busy],
    *run(flow) {
      return yield* flow.call(busy, {});
    },
  });
  await using app = testRuntime();
  const run = await app.start(w);
  expect(await code(run.output())).toBe("busy");
  expect((await run.settled()).error).toMatchObject({ retryAfterMs: 5000 });
  expect((await elsewhere(w)).error).toMatchObject({ retryable: true });
});
