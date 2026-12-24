import { agent, defineModule, pending, tool, type } from "../../../index.ts";
import { or, plan } from "../../../plan.ts";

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
  input: type({ order: "string" }),
  run: (order) => pending<string>(order),
});
export const notify = tool({
  name: "notify",
  input: type({ input: "string" }),
  run: ({ input }) => `told by ${input}`,
});
export const Order = type({
  id: "string",
  cents: "number",
  channels: type({ input: "string" }).array(),
});

export const order = plan({ name: "order", input: Order }, (p) => {
  const { id, cents, channels } = p.input;
  const large = p.compute("large", cents, (sum) => sum > 10_000);
  const draft = p.run("draft", writer, id);
  const review = p.call("review", askReviewer, { order: id }, { when: large });
  // Once the review is skipped or answered.
  const charge = p.call(
    "charge",
    payments.ops.charge,
    { order: id, cents },
    { after: [review] },
  );
  const told = p.each("notify", channels, notify, {
    after: [charge],
    tolerate: 1,
  });
  return {
    reply: draft,
    charge: charge.chargeId,
    said: or(review, "no review"),
    told,
  };
});
