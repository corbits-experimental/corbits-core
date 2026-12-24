// Whole programs, as an author would write them.
import { expect, test } from "bun:test";
import type { PortInput } from "@corbits-experimental/core-protocol";
import {
  agent,
  Failed,
  isFailed,
  pending,
  run,
  runtime,
  tool,
} from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { code } from "./pieces.ts";
import { incident } from "./programs/incident.ts";
import { charge, order, world } from "./programs/order.ts";
import { refund, shop, support } from "./programs/support.ts";

test("a large refund waits for a person, and a refusal never runs", async () => {
  await using app = testRuntime({
    replies: [
      refund.calls({ orderId: "42", euros: 80 }),
      { message: "Sorry.", topic: "refund" },
    ],
  });
  const chat = app.chat(support, {
    onGate: (gate) => gate.deny("past 30 days"),
  });
  const reply = await chat.send("Refund 42");
  expect(reply).toEqual({ message: "Sorry.", topic: "refund" });
  expect(await chat.calls(refund)).toMatchObject([
    { input: { euros: 80 }, error: { code: "denied" } },
  ]);
  expect(shop.refunded).toEqual([]);
  expect(app.left).toEqual([]);
});

test("a small one is not asked about; a reply that does not fit is asked for again", async () => {
  await using app = testRuntime({
    replies: [
      refund.calls({ orderId: "42", euros: 5 }),
      "no json",
      { message: 'Done, "5" back.', topic: "refund" },
      new Failed({ code: "down", message: "down" }),
    ],
  });
  const chat = app.chat(support);
  const said = chat.send("Refund 5");
  const kinds: string[] = [];
  for await (const part of said) kinds.push(part.type);
  expect(kinds).toEqual(["tool", "text", "text"]);
  expect((await said).message).toBe('Done, "5" back.');
  expect(shop.refunded).toEqual(["42:5"]);
  expect(await code(chat.send("and now?"))).toBe("down");
});

test("the text of one field, as it comes", async () => {
  const replies = [{ message: 'Hé "you"', topic: "other" }];
  await using app = testRuntime({ replies });
  let out = "";
  for await (const t of app.chat(support).send("hi").text("message")) out += t;
  expect(out).toBe('Hé "you"');
});

test("a gate with nobody to ask", async () => {
  const replies = [refund.calls({ orderId: "42", euros: 80 })];
  await using app = testRuntime({ replies });
  expect(await code(app.chat(support).send("x"))).toBe("waits-for-answer");
});

test("a tool's question is answered with what the tool then gives", async () => {
  const late = tool({ name: "late", run: () => pending<string>("When?") });
  const a = agent({ name: "a", instructions: "x", tools: [late] });
  await using app = testRuntime({ replies: [late.calls({}), "ok"] });
  const one = await app.start(a, "x");
  const gate = await one.gate();
  expect([gate.request, gate.type]).toEqual(["When?", "answer"]);
  await gate.answer("now");
  expect(await one.output()).toBe("ok");
});

const lines = (
  cents: number,
): { sku: string; qty: number; cents: number }[] => [
  { sku: "MUG", qty: 1, cents },
  { sku: "CUP", qty: 2, cents: 50 },
];
const fresh = (more: Partial<typeof world> = {}): void => {
  Object.assign(world, { log: [], price: 900, cardDown: 0, noCourier: false });
  Object.assign(world, more);
};
const outcome = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    return await p;
  } catch (error) {
    return isFailed(error) ? [error.code, error.message] : error;
  }
};

test("a small order is charged with nobody asked, in both runtimes", async () => {
  fresh({ cardDown: 1 });
  await using app = testRuntime();
  const one = await app.start(order, { id: "A-1", lines: lines(400) });
  expect(await one.output()).toEqual({ chargeId: "ch_500", tracking: "t-A-1" });
  expect(world.log).toEqual(["reserve MUG", "reserve CUP", "charge 500"]);
  const tries = await one.calls(charge);
  expect(tries.map((c) => c.error?.code ?? c.output?.chargeId)).toEqual([
    "network",
    "ch_500",
  ]);
  fresh();
  await using plain = runtime();
  const same = await plain.start(order, { id: "B-1", lines: lines(400) });
  expect((await same.output()).tracking).toBe("t-B-1");
  expect((await plain.open(order, same.id).output()).chargeId).toBe("ch_500");
});

test("a large one waits for the manager; no: nothing is done; yes: it goes on", async () => {
  fresh();
  await using app = testRuntime();
  const no = await app.start(order, { id: "A-2", lines: lines(40_000) });
  await (await no.gate("manager")).deny("too much");
  expect(await outcome(no.output())).toEqual(["denied", "too much"]);
  expect(world.log).toEqual([]);
  const yes = await app.start(order, { id: "A-3", lines: lines(40_000) });
  await (await yes.gate("manager")).approve({ principal: "pat" });
  expect((await yes.output()).tracking).toBe("t-A-3");
});

test("the child fails: all is undone, newest first", async () => {
  fresh({ noCourier: true });
  const failing = run(order, { id: "A-4", lines: lines(400) });
  expect(await outcome(failing)).toEqual(["no-courier", "nobody drives today"]);
  expect(world.log).toEqual([
    "reserve MUG",
    "reserve CUP",
    "charge 500",
    "refund ch_500",
    "release CUP",
    "release MUG",
  ]);
});

test("nobody answers in a day; and a runtime closed before its run ended", async () => {
  fresh();
  const app = testRuntime();
  const one = await app.start(order, { id: "A-5", lines: lines(40_000) });
  await one.gate("manager");
  await app.pass("23h");
  expect((await one.settled()).status).toBe("waiting");
  await app.pass("1h");
  expect(await code(one.output())).toBe("timeout");
  const two = await app.start(order, { id: "A-6", lines: lines(4) });
  const output = code(two.output());
  await app[Symbol.asyncDispose]();
  expect(await output).toBe("closed");
  expect(await code(app.start(order, { id: "A-7", lines: [] }))).toBe("closed");
});

const plans = (r: PortInput<"inference", "complete">): string => {
  if (r.options?.systemPrompt?.includes("You read the") ?? false) {
    return '```json\n{"cause":"deploy","sure":true}\n```';
  }
  const isNoted = JSON.stringify(r.turns.at(-1)).includes("only EU");
  return JSON.stringify({ plan: isNoted ? "roll back EU" : "roll back" });
};
test("an incident: findings side by side, a note in the middle, a second plan", async () => {
  await using app = testRuntime({ replies: plans });
  const one = await app.start(incident, { what: "slow" });
  await one.gate("plan");
  await one.send("only EU");
  const gate = await one.gate("plan-2");
  expect(gate.request).toEqual({ plan: "roll back EU" });
  await gate.answer({ yes: true });
  expect(await one.output()).toEqual({
    plan: "roll back EU",
    result: "did roll back EU",
  });
});
