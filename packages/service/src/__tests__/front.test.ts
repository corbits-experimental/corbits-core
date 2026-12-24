// What a program at a hub may count on: an answer is there once it is written, and every wait is told.
import { expect, test } from "bun:test";
import {
  agent,
  defineModule,
  tool,
  type,
  workflow,
  type Workflow,
} from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import { connect, worker } from "../index.ts";
import { code, hubFor, quick } from "./pieces.ts";

const bank = defineModule({
  name: "bank",
  inputs: { paid: type({ ok: "boolean" }) },
});
const pays = workflow({
  name: "pays",
  version: "1",
  uses: [bank],
  *run(flow) {
    yield* flow.approve("go");
    return yield* flow.receive(bank.inputs.paid);
  },
});

test("an approval comes back with no worker there, and is not asked again", async () => {
  await using at = hubFor(pays);
  const { app, here, heard } = at;
  const run = await app.start(pays);
  {
    await using _ = worker({ hub: here.url, token: "ex", uses: [pays] });
    await run.gate("go");
  }
  const [gate] = await run.gates();
  expect(await quick(code(gate?.approve() ?? Bun.sleep(0)))).toEqual({
    gave: undefined,
  });
  // Written down, and never shown as open again.
  expect(await run.gates()).toEqual([]);
  const pushed = run.push(bank.inputs.paid({ ok: true }, { id: "1" }));
  const state = run.state();
  expect(await quick(state)).toBe("still waits");
  await Bun.sleep(3500);
  expect(heard.join("\n")).toContain("is a worker that serves it connected");
  await using _ = worker({ hub: here.url, token: "ex", uses: [pays] });
  expect((await state).gates).toEqual([]);
  const event = await pushed;
  expect(await run.output()).toEqual({ ok: true });
  // The webhook is sent again, after the run ended.
  const again = await run.push(bank.inputs.paid({ ok: true }, { id: "1" }));
  expect(again.id).toBe(event.id);
}, 30_000);

test("a push that nobody takes up is told, and one that does not wait comes back", async () => {
  await using at = hubFor(pays);
  const { app, here, heard } = at;
  const run = await app.start(pays);
  {
    await using _ = worker({ hub: here.url, token: "ex", uses: [pays] });
    await (await run.gate("go")).approve();
    await run.settled();
  }
  const paid = bank.inputs.paid({ ok: true }, { id: "1" });
  expect(await quick(run.push(paid, { wait: false }))).toBeUndefined();
  void run.settled();
  await Bun.sleep(16_000);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("start a worker that serves pays");
  await using _ = worker({ hub: here.url, token: "ex", uses: [pays] });
  expect(await run.output()).toEqual({ ok: true });
  const wrong = connect({ hub: here.url, token: "nobody" });
  expect(await code(wrong.live())).toBe("unauthorized");
}, 40_000);

test("output with no worker waits and says what for", async () => {
  const there = agent({ name: "there", instructions: "x" });
  await using at = hubFor("there");
  const run = await at.app.start(there, "x");
  const output = run.output();
  await Bun.sleep(4000);
  expect(at.heard.join("\n")).toContain(run.id);
  await using _ = worker({
    hub: at.here.url,
    token: "ex",
    uses: [there],
    inference: scripted(["from afar"]),
  });
  expect(await output).toBe("from afar");
}, 30_000);

const greet = (word: string): Workflow => {
  const say = tool({ name: "say", run: () => word });
  return workflow({
    name: "greet",
    version: "1",
    uses: [say],
    *run(flow) {
      return yield* flow.call(say, {});
    },
  });
};
test("a worker with two definitions of one name and hash does not start", async () => {
  const uses = [greet("ann"), greet("bob")];
  await using at = hubFor("greet");
  expect(() => worker({ hub: at.here.url, token: "ex", uses })).toThrow(
    "two different definitions of greet",
  );
});

test("a chat over a hub: the tool's own rule asks, and the reply is typed", async () => {
  const refund = tool({
    name: "refund",
    input: type({ euros: "number" }),
    approve: ({ euros }) => euros > 50 && "Refunds over 50 EUR need a person.",
    run: ({ euros }) => euros,
  });
  const support = agent({
    name: "support",
    instructions: "x",
    tools: [refund],
    output: type({ message: "string" }),
    conversation: true,
  });
  await using at = hubFor(support);
  await using _ = worker({
    hub: at.here.url,
    token: "ex",
    uses: [support],
    inference: scripted([refund.calls({ euros: 80 }), { message: "Sorry." }]),
  });
  const why: unknown[] = [];
  const chat = at.app.chat(support, {
    onGate: (gate) => {
      why.push(gate.reason);
      return gate.deny("past 30 days");
    },
  });
  expect((await chat.send("Refund 42")).message).toBe("Sorry.");
  expect(why).toEqual(["Refunds over 50 EUR need a person."]);
}, 20_000);

test("names, pools, a mounted fetch and a worker with a script", async () => {
  const there = agent({ name: "there", instructions: "x" });
  await using at = hubFor("there");
  await using _ = worker({
    hub: at.here.url,
    token: "ex",
    uses: [there],
    inference: scripted(["from afar"]),
  });
  const run = await at.app.start(there, "x", { pool: "gpu" });
  expect(await run.output()).toBe("from afar");
  const lost = await at.app.start(there, "x", {
    pool: "cpu",
    startWithin: "50ms",
  });
  expect(await code(lost.output())).toBe("schedule-to-start-exceeded");
  const asAnn = { principal: "ann" } as never;
  expect(await code(at.app.start(there, "x", asAnn))).toBe("principal-at-hub");
  const headers = { authorization: "Bearer op" };
  const answer = await at.here.fetch(
    new Request("http://any/runs", { headers }),
  );
  expect(answer.status).toBe(200);
  expect(await at.app.live()).toEqual([]);
  expect((await at.app.runs()).map(({ id }) => id)).toEqual([run.id, lost.id]);
  await lost.delete();
  expect((await at.app.runs()).map(({ id }) => id)).toEqual([run.id]);
}, 20_000);
