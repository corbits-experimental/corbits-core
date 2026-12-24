// A conversation: its turns, its gates, and what it is once more after a crash.
import { expect, test } from "bun:test";
import {
  agent,
  extend,
  Failed,
  memory,
  runtime,
  type,
  type Gate,
  type RuntimeOptions,
} from "../../index.ts";
import { says, scripted, testRuntime } from "../../testing.ts";
import { code, model, refund, talker } from "./pieces.ts";

test("onGate is told once of a gate, and may leave it to somebody else", async () => {
  const told: Gate[] = [];
  const { promise: isTold, resolve } = Promise.withResolvers<Gate>();
  await using app = runtime({
    inference: scripted([refund.calls({ cents: 900 }), "bye"]),
  });
  const chat = app.chat(talker, {
    onGate: (gate) => {
      told.push(gate);
      resolve(gate);
    },
  });
  const reply = chat.send("x");
  const gate = await isTold;
  await Bun.sleep(50);
  expect(told).toHaveLength(1);
  await gate.approve();
  expect(await reply).toBe("bye");
});

test("in a test a gate that onGate leaves open ends the wait, and two of one tool are told apart", async () => {
  const both = [1, 2].map((n) => refund.calls({ cents: 900 + n }));
  await using app = testRuntime({ replies: [says("", { calls: both }), "ok"] });
  const told: Gate[] = [];
  const chat = app.chat(talker, { onGate: (gate) => void told.push(gate) });
  expect(await code(chat.send("x"))).toBe("waits");
  expect(told.map((g) => g.name)).toEqual(["refund", "refund"]);
  expect(new Set(told.map((g) => g.id)).size).toBe(2);
});

test("a reply that does not fit is asked for twice more, and no longer", async () => {
  let asked = 0;
  const shaped = agent({
    name: "shaped",
    instructions: "x",
    output: type({ ok: "boolean" }),
  });
  const replies = (): string => {
    asked += 1;
    return "no";
  };
  await using app = testRuntime({ replies });
  const { error } = await (await app.start(shaped, "x")).settled();
  expect([asked, error?.code]).toEqual([3, "invalid-output"]);
  expect(error?.message).toContain("3 replies in a row that do not fit");
});

test("sends wait their turn, and one id begins a conversation or goes on with it", async () => {
  const stores = memory();
  const options = (...replies: string[]): RuntimeOptions => ({
    stores,
    uses: [talker],
    inference: scripted(replies),
  });
  const first = runtime(options("one", "two"));
  const chat = first.chat(talker, { runId: "tides" });
  const both = await Promise.all([chat.send("1"), chat.send("2")]);
  expect(both).toEqual(["one", "two"]);
  await first[Symbol.asyncDispose]();
  await using app = runtime(options("three"));
  const again = app.chat(talker, { runId: "tides" });
  expect(await again.send("3")).toBe("three");
  expect((await again.run.state()).conversation).toHaveLength(6);
});

test("a turn that fails throws, and does not give the reply before it", async () => {
  await using app = testRuntime({
    replies: ["first", new Failed({ code: "down", message: "down" })],
  });
  const chat = app.chat(talker);
  expect(await chat.send("one")).toBe("first");
  expect(await code(chat.send("two"))).toBe("down");
});

test("extend gives an agent back, with its model and its conversation", async () => {
  const inner = agent({
    name: "inner",
    instructions: "x",
    conversation: true,
    model: model("hello"),
  });
  const outer = extend(inner, { id: "log", decide: ({ inner: go }) => go() });
  await using app = runtime();
  expect(await app.chat(outer).send("x")).toBe("hello");
});
