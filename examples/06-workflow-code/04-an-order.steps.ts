// The order of 04-an-order as a plan, with each kind of step in its place.
// Rust validates the order, an agent drafts the reply, a person reviews any
// order above $100, a module's op charges it, the run waits until a
// deadline for that charge to settle, and each channel the customer named
// is told, with one failure tolerated. Code that only decides, like
// `validate` and `settles`, is a function. What acts on the world, like the
// charge, the notice and the question, is an op or a tool. The Rust rules
// are in examples/rust/orders/src/lib.rs.

import { readFileSync } from "node:fs";
import {
  agent,
  defineModule,
  pending,
  tool,
  type,
  wasm,
} from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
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
const askReviewer = tool({
  name: "ask_reviewer",
  input: type({ input: "string" }),
  run: (asked) => pending<string>(asked),
});
const notify = tool({
  name: "notify",
  input: type({ input: "string" }),
  run: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `told by ${input}`;
  },
});

const orderRules = await wasm(
  readFileSync(new URL("../rust/orders/orders.wasm", import.meta.url)),
);
// What `validate` gives is held against this shape when it runs.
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

const order = plan({ name: "order", input: Order }, (p) => {
  const checked = p.compute("validate", p.input, validate, {
    output: ValidatedOrder,
  });
  const draft = p.run("draft", writer, checked.summary);
  // The person is asked only once the reply is written, so the review
  // comes `after` the draft, though it does not read it.
  const review = p.call("review", askReviewer, checked.summary, {
    after: [draft],
    when: checked.review,
  });
  // The charge waits for the draft and the review to settle. When no
  // review is due, the review is skipped and the charge follows the
  // draft. When one is due, the charge waits for the person's answer.
  const charge = p.call(
    "charge",
    payments.ops.charge,
    { order: checked.id, cents: checked.cents },
    { after: [draft, review] },
  );
  const paid = p.receive("paid", payments.inputs.settled, {
    of: charge.chargeId,
    where: settles,
    timeout: "24h",
  });
  const told = p.each("notify", checked.channels, notify, {
    after: [paid],
    tolerate: 1,
  });
  return { reply: draft, told };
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
console.log((await small.state()).steps["review"]?.phase); // "skipped"

// $400 is reviewed by a person before it is charged.
const large = await app.start(order, {
  id: "A-2",
  cents: 40_000,
  channels: ["email"],
});
const review = await large.gate("review");
console.log(review.request); // {"input": "Order A-2 for $400.00"}
await review.answer("Approved.", { principal: "pat" });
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
console.log({ message: error?.message, code: error?.code }); // {"message": "step validate: order A-3 is for nothing", "code": "compute-function"}
