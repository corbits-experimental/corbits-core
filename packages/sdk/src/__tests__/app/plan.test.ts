import { expect, test } from "bun:test";
import {
  call,
  compute,
  defineWorkflow,
  firstOf,
  from,
  literal,
  map,
  object,
  run,
  tool,
} from "../../internal/lower.ts";
import { testRuntime } from "../../testing.ts";
import { order, payments, writer } from "./programs/plan.ts";

const byHand = defineWorkflow({
  id: "order",
  steps: {
    large: compute((sum: number) => sum > 10_000, {
      input: from("input.cents"),
    }),
    draft: run(writer, { input: from("input.id") }),
    review: tool("ask_reviewer", {
      input: object({ order: from("input.id") }),
      when: from("steps.large.output"),
    }),
    charge: call(payments.ops.charge, {
      after: ["review", "large"],
      input: object({ order: from("input.id"), cents: from("input.cents") }),
    }),
    notify: map(tool("notify"), {
      after: ["charge"],
      input: from("input.channels"),
      tolerate: 1,
    }),
  },
  output: object({
    reply: from("steps.draft.output"),
    charge: from("steps.charge.output.chargeId"),
    said: firstOf(from("steps.review.output"), literal("no review")),
    told: from("steps.notify.output"),
  }),
});
test("a plan is the workflow written by hand: one hash", () => {
  expect(order.hash).toBe(byHand.hash);
});
test("a skipped review does not skip the charge", async () => {
  await using app = testRuntime({
    replies: ["Thanks.", "Thanks!"],
    adapters: {
      payments: payments.adapter({
        charge: ({ order: of }) => ({
          ok: true,
          output: { chargeId: `ch_${of}` },
        }),
      }),
    },
  });
  const small = await app.start(order, {
    id: "A",
    cents: 5,
    channels: [{ input: "sms" }],
  });
  expect(await small.output()).toEqual({
    reply: "Thanks.",
    charge: "ch_A",
    said: "no review",
    told: ["told by sms"],
  });
  const big = await app.start(order, { id: "B", cents: 50_000, channels: [] });
  await (await big.gate()).answer("fine");
  expect((await big.output()).said).toBe("fine");
});
