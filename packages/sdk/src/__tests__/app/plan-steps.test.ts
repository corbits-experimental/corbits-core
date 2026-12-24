import { expect, test } from "bun:test";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import {
  defineWorkflow,
  equals,
  from,
  literal,
  loop,
  object,
  race,
  send,
  tool as step,
  wait,
} from "../../internal/lower.ts";
import { agent, defineModule, pending, tool, type } from "../../index.ts";
import { gave, is, or, plan } from "../../plan.ts";
import { testRuntime } from "../../testing.ts";
import { thrown } from "./pieces.ts";

const editor = agent({ name: "editor", instructions: "Shorten it." });
const askEditor = tool({
  name: "ask_editor",
  input: type({ draft: "string" }),
  run: ({ draft }) => pending<string>(draft),
});
const publish = tool({
  name: "publish",
  input: type({ note: "string" }),
  run: ({ note }) => `published: ${note}`,
});

const isLong = ({ output }: { output: unknown }) =>
  String(output).split(" ").length > 3;
const tooLong = (round: { output: unknown; iteration: number }) =>
  `Attempt ${round.iteration} was too long: ${String(round.output)}`;
test("loop: round again until while says no, and what it gives is typed", async () => {
  const how = { while: isLong, carry: tooLong, maxIterations: 5 };
  const shorten = plan({ name: "shorten", input: type("string") }, (p) => {
    const last = p.loop("shorten", editor, p.input, how);
    return { tagline: last.output, rounds: last.iterations };
  });
  const byHand = defineWorkflow({
    id: "shorten",
    steps: { shorten: loop(editor, { ...how, input: from("input") }) },
    output: object({
      tagline: from("steps.shorten.output.output"),
      rounds: from("steps.shorten.output.iterations"),
    }),
  });
  expect(shorten.hash).toBe(byHand.hash);
  await using app = testRuntime({ replies: ["one two three four", "one two"] });
  expect(await (await app.start(shorten, "a long tagline")).output()).toEqual({
    tagline: "one two",
    rounds: 2,
  });
  expect(JSON.stringify(app.asked[1]?.turns)).toContain(
    "Attempt 1 was too long: one two three four",
  );
});

const launch = plan(
  { name: "launch", input: type({ draft: "string" }) },
  (p) => {
    const first = p.race("answer", p.input, (r) => ({
      approved: r.call(askEditor),
      expired: r.wait("24h"),
    }));
    const out = p.call(
      "publish",
      publish,
      { note: gave(first, "approved") },
      { when: is(first.winner, "approved") },
    );
    const nudge = p.send("nudge", "editor@example.com", p.input.draft, {
      subject: "Still waiting",
      when: is(first.winner, "expired"),
    });
    return {
      winner: first.winner,
      out: or(out, "not published"),
      nudged: or(nudge, null),
    };
  },
);
const won = (name: string) =>
  equals(from("steps.answer.output.winner"), literal(name));
test("race and send: the hash of the same written by hand", () => {
  const byHand = defineWorkflow({
    id: "launch",
    steps: {
      answer: race(
        { approved: step("ask_editor"), expired: wait({ forMs: 86_400_000 }) },
        { input: from("input") },
      ),
      publish: step("publish", {
        input: object({ note: from("steps.answer.output.output") }),
        when: won("approved"),
      }),
      nudge: send("editor@example.com", {
        subject: "Still waiting",
        input: from("input.draft"),
        when: won("expired"),
      }),
    },
    output: object({
      winner: from("steps.answer.output.winner"),
      out: {
        firstOf: [from("steps.publish.output"), literal("not published")],
      },
      nudged: { firstOf: [from("steps.nudge.output"), literal(null)] },
    }),
  });
  expect(launch.hash).toBe(byHand.hash);
});
test("race and send: a person in time, and nobody in a day", async () => {
  const messaging = createMessagingMemory();
  await using app = testRuntime({ adapters: { messaging } });
  const one = await app.start(launch, { draft: "Boil water." });
  await (await one.gate()).answer("Ship it.");
  expect(await one.output()).toEqual({
    winner: "approved",
    out: "published: Ship it.",
    nudged: null,
  });
  expect(messaging.sent).toEqual([]);
  const two = await app.start(launch, { draft: "Boil water." });
  await two.gate();
  await app.pass("24h");
  expect((await two.output()).winner).toBe("expired");
  expect(messaging.sent).toMatchObject([
    {
      to: "editor@example.com",
      subject: "Still waiting",
      payload: { data: "Boil water." },
    },
  ]);
});
const late = (when: boolean) =>
  thrown(() =>
    plan({ name: "p", input: type({ draft: "string" }) }, (p) => {
      const first = p.race("answer", p.input, (r) => ({
        yes: r.call(askEditor),
        late: r.wait("1h"),
      }));
      const note = { note: gave(first, "yes") };
      if (when)
        p.call("out", publish, note, { when: is(first.winner, "late") });
      else p.call("out", publish, note);
    }),
  );
test("what a racer gave is read only where it won", () => {
  for (const why of [late(true), late(false)])
    expect(why).toContain(
      'read it in the input of a step with when: is(answer.winner, "yes")',
    );
  expect(
    thrown(() =>
      plan({ name: "p" }, (p) =>
        gave(
          p.race("a", 1, (r) => ({ x: r.wait("1h"), y: r.wait("2h") })),
          "x",
        ),
      ),
    ),
  ).toContain("its output reads what racer x gave");
});
test("two inputs race, each told from another order's", async () => {
  const id = type({ orderId: "string" });
  const shop = defineModule({
    name: "shop",
    inputs: { shipped: id, withdrawn: id },
  });
  const w = plan({ name: "w", input: id }, (p) => {
    const mine = {
      where: (came: { orderId: string }, of: { orderId: string }) =>
        came.orderId === of.orderId,
    };
    return {
      winner: p.race("outcome", p.input, (r) => ({
        shipped: r.receive(shop.inputs.shipped, mine),
        withdrawn: r.receive(shop.inputs.withdrawn, mine),
      })).winner,
    };
  });
  await using app = testRuntime();
  const one = await app.start(w, { orderId: "A" });
  await one.push(shop.inputs.shipped({ orderId: "B" }, { id: "1" }));
  await one.push(shop.inputs.withdrawn({ orderId: "A" }, { id: "2" }));
  expect(await one.output()).toEqual({ winner: "withdrawn" });
});

test("a part of a shaped reply, a list a tool gives, an item that is text", async () => {
  const sorter = agent({
    name: "sorter",
    instructions: "Sort it.",
    output: type({ topic: "string" }),
  });
  const channels = tool({
    name: "channels",
    input: type({ topic: "string" }),
    run: ({ topic }) => [`${topic}-mail`, `${topic}-sms`],
  });
  const tell = tool({
    name: "tell",
    input: type({ input: "string" }),
    run: ({ input }) => `told ${input}`,
  });
  const w = plan({ name: "w" }, (p) => {
    const sorted = p.run("sort", sorter, "a ticket");
    return {
      told: p.each(
        "tell",
        p.call("find", channels, { topic: sorted.topic }).value,
        tell,
      ),
    };
  });
  await using app = testRuntime({ replies: [{ topic: "ops" }] });
  expect(await (await app.start(w)).output()).toEqual({
    told: ["told ops-mail", "told ops-sms"],
  });
});
