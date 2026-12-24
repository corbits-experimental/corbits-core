// The shop of the proposal, whole. What the proposal quotes is quoted from here, and proposal.test.ts runs it.
//
// It stands in this package because its last part has a hub. The parts are in the order of the proposal; each `// ->` is what the line above it prints.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agent,
  Failed,
  isFailed,
  runtime,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
import { sqlite } from "@corbits-experimental/core/sqlite";
import { load } from "@corbits-experimental/core/stored";
import { testRuntime } from "@corbits-experimental/core/testing";
import { connect, hub, worker } from "../../index.ts";

// --- 1. A tool

const refund = tool({
  name: "refund",
  description: "Refund an order.",
  input: type({ orderId: "string", euros: "number > 0" }),
  approve: ({ euros }) => euros > 50 && "Refunds over 50 EUR need a person.",
  run: ({ euros }) => ({ refunded: euros }),
});

// --- 2. An agent that uses the tool

const support = agent({
  name: "support",
  instructions: "You help customers of a kitchen shop.",
  tools: [refund],
  output: type({ message: "string", topic: "'refund' | 'other'" }),
  conversation: true,
});

{
  await using app = testRuntime({
    replies: [
      refund.calls({ orderId: "42", euros: 80 }),
      { message: "Sorry, I may not.", topic: "refund" },
    ],
  });
  const chat = app.chat(support, {
    onGate: (gate) => gate.deny("past 30 days"),
  });
  const reply = await chat.send("My kettle broke. I want my 80 euros back.");
  console.log(reply.topic, reply.message);
  // -> refund Sorry, I may not.
  const [call] = await chat.calls(refund);
  console.log(call?.error?.code);
  // -> denied
}

// --- 3. A workflow

const Order = type({ id: "string", cents: "number" });
const Charge = type({ chargeId: "string" });
// What the payment provider holds, by the order's id: asked twice for one order, it charges once.
const provider = new Map<string, string>();
const charge = tool({
  name: "charge",
  input: type({ order: "string", cents: "number" }),
  output: Charge,
  idempotent: true,
  run: ({ order }) => {
    const chargeId = provider.get(order) ?? `ch_${order}`;
    provider.set(order, chargeId);
    return { chargeId };
  },
});
const book = tool({
  name: "book",
  input: type({ order: "string" }),
  run: ({ order }) => {
    if (order === "island") {
      throw new Failed({ code: "no-courier", message: "nobody goes there" });
    }
    return { tracking: `t-${order}` };
  },
});
const shipping = workflow({
  name: "shipping",
  version: "1",
  input: type({ order: "string" }),
  uses: [book],
  *run(flow, { order }) {
    return yield* flow.call(book, { order });
  },
});

const first = workflow({
  name: "order",
  version: "1",
  input: Order,
  uses: [charge, shipping],
  *run(flow, { id, cents }) {
    const { chargeId } = yield* flow.call(charge, { order: id, cents });
    const { tracking } = yield* flow.child(shipping, { order: id });
    return { chargeId, tracking };
  },
});

// --- 4. A workflow that asks, and takes things back

const giveBack = tool({
  name: "give_back",
  input: type({ order: "string", "paid?": Charge }),
  // A crash can cut the charge off, and then nobody knows what it gave; and it can cut this off, and then it runs again. The order's id is enough for both.
  idempotent: true,
  run: ({ order }) => ({ given: provider.delete(order) }),
});
const order = workflow({
  name: "order",
  version: "2",
  input: Order,
  // Orders that began in version 1 end in version 1.
  previous: [first],
  uses: [charge, giveBack, shipping],
  *run(flow, { id, cents }) {
    if (cents > 10_000) yield* flow.approve("manager", { id, cents });
    const { chargeId } = yield* flow.call(
      charge,
      { order: id, cents },
      { undo: (paid) => flow.call(giveBack, { order: id, paid }) },
    );
    const { tracking } = yield* flow.child(shipping, { order: id });
    return { chargeId, tracking };
  },
});

// --- 5. Running it and testing it

{
  await using app = testRuntime();
  const run = await app.start(order, { id: "A", cents: 40_000 });
  const gate = await run.gate("manager");
  await gate.approve();
  const { tracking } = await run.output();
  console.log(tracking);
  // -> t-A

  const lost = await app.start(order, { id: "island", cents: 500 });
  try {
    await lost.output();
  } catch (error) {
    if (!isFailed(error, "no-courier")) throw error;
    console.log(error.message, provider.has("island"));
    // -> nobody goes there false
  }
}

// --- After a crash or a deploy: another runtime over the same file goes on

const dir = mkdtempSync(join(tmpdir(), "shop-"));
{
  const file = join(dir, "shop.db");
  let id = "";
  {
    await using before = runtime({ stores: sqlite(file) });
    const run = await before.start(order, { id: "B", cents: 20_000 });
    await run.gate("manager");
    id = run.id;
  }
  await using after = runtime({ stores: sqlite(file), uses: [order] });
  const run = after.open(order, id);
  await (await run.gate("manager")).approve({ principal: "pat" });
  console.log(await run.output());
  // -> { chargeId: "ch_B", tracking: "t-B" }
}

// --- 6. More than one process

{
  await using here = hub({
    stores: sqlite(join(dir, "hub.db")),
    operators: { front: { token: "front-secret" } },
    workers: { a: { token: "a-secret", serves: [order] } },
  });
  await using mine = worker({
    hub: here.url,
    token: "a-secret",
    uses: [order],
  });
  // In a process of its own, a worker ends with `await mine.stopped`.
  void mine.stopped;
  const app = connect({ hub: here.url, token: "front-secret" });
  const run = await app.start(order, { id: "C", cents: 500 });
  console.log(await run.output());
  // -> { chargeId: "ch_C", tracking: "t-C" }
}
rmSync(dir, { recursive: true });

// --- 7. Workflows your users edit

{
  const saved = load(
    {
      id: "thanks",
      steps: { paid: { tool: "charge", input: { from: "input" } } },
    },
    { uses: [charge] },
  );
  await using app = testRuntime();
  const run = await app.start(saved, { order: "D", cents: 5 });
  console.log(await run.output());
  // -> { paid: { chargeId: "ch_D" } }
}
