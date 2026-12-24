// An order from start to end, with each kind of line in its place. Rust
// validates the order, an agent drafts the reply, a person reviews any
// order above $100, a module's op charges it, the run waits until a
// deadline for that charge to settle, and each channel the customer named
// is told, with one failure tolerated. Code that only decides, like
// `validate` and `settles`, is called as it stands. What acts on the world,
// like the charge and the notice, or waits for somebody, like the review,
// goes through `flow`. The Rust rules are in
// examples/rust/orders/src/lib.rs.

import { readFileSync } from "node:fs";
import {
  agent,
  defineModule,
  tool,
  type,
  wasm,
  workflow,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const Order = type({ id: "string", cents: "number", channels: "string[]" });
const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ order: "string", cents: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});
const writer = agent({
  name: "writer",
  instructions: "Write the customer a one-line thank-you for the order.",
});
const notify = tool({
  name: "notify",
  input: type({ channel: "string" }),
  run: ({ channel }) => {
    if (channel === "fax") throw new Error("no fax line");
    return `told by ${channel}`;
  },
});

const orderRules = await wasm(
  readFileSync(new URL("../rust/orders/orders.wasm", import.meta.url)),
);
// Nobody checks a wasm function's types here, so what it gives is held
// against a shape when it comes.
const ValidatedOrder = type({
  id: "string",
  cents: "number",
  channels: "string[]",
  review: "boolean",
  summary: "string",
});
type Validated = typeof ValidatedOrder.infer;
type Receipt = { chargeId: string; paid: boolean };
const validate = orderRules.fn<[typeof Order.infer], Validated>("validate");
const settles = orderRules.fn<[Receipt, string], boolean>("settles");

const order = workflow({
  name: "order",
  version: "1",
  input: Order,
  uses: [writer, payments, notify],
  *run(flow, given) {
    const { id, cents, channels, review, summary } = ValidatedOrder.assert(
      validate(given),
    );
    const reply = yield* flow.child(writer, summary);
    // The person is asked only once the reply is written. A no ends the
    // run here, before anything is charged.
    if (review) yield* flow.approve("review", summary);
    const { chargeId } = yield* flow.call(payments.ops.charge, {
      order: id,
      cents,
    });
    yield* flow.receive(payments.inputs.settled, {
      where: (receipt) => settles(receipt, chargeId),
      timeout: "24h",
    });
    const told = yield* flow.all(
      channels.map((channel) => flow.call(notify, { channel })),
      { tolerate: 1 },
    );
    return { reply, told };
  },
});

await using app = testRuntime({
  replies: ["Thank you: your kettle is on its way.", "Thanks for the order!"],
  adapters: {
    payments: payments.adapter({
      charge: (sale) => ({
        ok: true,
        output: { chargeId: `ch_${sale.order}` },
      }),
    }),
  },
});
const paymentSettled = (chargeId: string, eventId: string) =>
  payments.inputs.settled({ chargeId, paid: true }, { id: eventId });

// $40 needs no review. The run charges, then waits for the payment to
// settle. Had nothing come within a day, the run would fail with the code
// `timeout` (05-workflow-time-and-events/05-a-wait-and-a-deadline).
const small = await app.start(order, {
  id: "A-1",
  cents: 4000,
  channels: ["email", "fax", "sms"],
});
console.log((await small.settled()).waitingOn); // "input"
await small.push(paymentSettled("ch_A-1", "evt_1"));
console.log(await small.output()); // {"reply": "Thank you: your kettle is on its way.", "told": ["told by email", null, "told by sms"]}
// Nobody was asked: the log knows of no such step.
console.log("review" in (await small.state()).steps); // false

// $400 is reviewed by a person before it is charged.
const large = await app.start(order, {
  id: "A-2",
  cents: 40_000,
  channels: ["email"],
});
const review = await large.gate("review");
console.log(review.request); // "Order A-2 for $400.00"
await review.approve({ principal: "pat" });
await large.push(paymentSettled("ch_A-2", "evt_2"));
console.log(await large.output()); // {"reply": "Thanks for the order!", "told": ["told by email"]}

// An order for nothing stops at validate. The Rust says why, and the run
// fails.
const empty = await app.start(order, {
  id: "A-3",
  cents: 0,
  channels: ["email"],
});
const { error } = await empty.settled();
console.log({ message: error?.message, code: error?.code }); // {"message": "order A-3 is for nothing", "code": "threw"}
