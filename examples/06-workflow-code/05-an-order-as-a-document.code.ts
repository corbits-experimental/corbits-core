// The order of 04-an-order as a plan, without a shape for what `validate`
// gives, because a document cannot hold one. This file holds the module,
// agent, tools and Rust functions that the document in
// 05-an-order-as-a-document names, and the plan whose hash the document
// matches.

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

const Order = type({ id: "string", cents: "number", channels: "string[]" });
export const payments = defineModule({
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
export const writer = agent({
  name: "writer",
  instructions: "Write the customer a one-line thank-you for the order.",
});
export const askReviewer = tool({
  name: "ask_reviewer",
  input: type({ input: "string" }),
  run: (order) => pending<string>(order),
});
export const notify = tool({
  name: "notify",
  input: type({ input: "string" }),
  run: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `told by ${input}`;
  },
});

export const orderRules = await wasm(
  readFileSync(new URL("../rust/orders/orders.wasm", import.meta.url)),
);
interface Validated {
  id: string;
  cents: number;
  channels: string[];
  review: boolean;
  summary: string;
}
type Receipt = { chargeId: string; paid: boolean };
const validate = orderRules.fn<[typeof Order.infer], Validated>("validate");
const settles = orderRules.fn<[Receipt, string], boolean>("settles");

export const inCode = plan({ name: "order", input: Order }, (p) => {
  const checked = p.compute("validate", p.input, validate);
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
