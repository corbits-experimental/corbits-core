// An order from start to end, with each kind of step in its place. Rust
// validates the order, an agent drafts the reply, a person reviews any
// order above $100, a module's op charges it, the run waits until a
// deadline for that charge to settle, and each channel the customer named
// is told, with one failure tolerated. Code that only decides, like
// `validate` and `settles`, is a function. Code that acts on the world,
// like the charge, the notice and the question, is an op or a tool behind a
// port. The Rust rules are in examples/rust/orders/src/lib.rs.

import { readFileSync } from "node:fs";
import {
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import {
  call,
  compute,
  defineAgent,
  defineWorkflow,
  from,
  map,
  object,
  receive,
  run,
  tool,
  wasm,
} from "@corbits-experimental/core";
import { type } from "arktype";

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
const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write the customer a one-line thank-you for the order.",
});
const askReviewer = defineTool({
  name: "ask_reviewer",
  handler: (order) => ({ pending: { request: order } }),
});
const notify = defineTool({
  name: "notify",
  input: type({ input: "string" }),
  handler: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `told by ${input}`;
  },
});

const orderRules = await wasm(
  readFileSync(new URL("../rust/orders/orders.wasm", import.meta.url)),
);
// Each path read from validate's output is checked against this shape when
// the workflow is defined, and each output is checked when it runs.
const ValidatedOrder = type({
  id: "string",
  cents: "number",
  channels: "string[]",
  review: "boolean",
  summary: "string",
});
const validated = (field: string) => from(`steps.validate.output.${field}`);

const orderWorkflow = defineWorkflow({
  id: "order",
  steps: {
    validate: compute(orderRules.fn("validate"), { returns: ValidatedOrder }),
    draft: run(writer, { input: validated("summary") }),
    // The person is asked only once the reply is written, so the review
    // comes `after` the draft, though it does not read it.
    review: tool("ask_reviewer", {
      after: ["draft"],
      input: validated("summary"),
      when: validated("review"),
    }),
    // As in 04-workflow-failure/04-a-step-after-several, the charge waits
    // for the draft and the review to settle. When no review is due, the
    // review is skipped and the charge follows the draft. When one is due,
    // the charge waits for the person's answer.
    charge: call(payments.ops.charge, {
      after: ["draft", "review"],
      input: object({ order: validated("id"), cents: validated("cents") }),
    }),
    paid: receive(payments.inputs.settled, {
      input: from("steps.charge.output.chargeId"),
      where: orderRules.fn("settles"),
      timeoutMs: 86_400_000,
    }),
    notify: map(tool("notify"), {
      after: ["paid"],
      input: validated("channels"),
      tolerate: 1,
    }),
  },
  output: object({
    reply: from("steps.draft.output"),
    told: from("steps.notify.output"),
  }),
});

await using runtime = createLocalRuntime({
  script: ["Thank you: your kettle is on its way.", "Thanks for the order!"],
  tools: [askReviewer, notify],
  ports: {
    payments: payments.adapter({
      charge: ({ order }) => ({
        ok: true,
        output: { chargeId: `ch_${order}` },
      }),
    }),
  },
});
const paymentSettled = (chargeId: string, eventId: string) =>
  payments.inputs.settled({ chargeId, paid: true }, { id: eventId });

// $40 needs no review. The run charges, then waits for the payment to
// settle. Had nothing come within a day, the step would fail with code
// "timeout" (05-workflow-time-and-events/05-a-wait-and-a-deadline).
const charged = await runtime.run(orderWorkflow, {
  input: { id: "A-1", cents: 4000, channels: ["email", "fax", "sms"] },
});
console.log(charged.waitingOn); // "input"
await runtime.push(charged.runId, paymentSettled("ch_A-1", "evt_1"));
const smallOrder = await runtime.run(charged.runId);
console.log(smallOrder.output); // {"reply": "Thank you: your kettle is on its way.", "told": ["told by email", null, "told by sms"]}
console.log(smallOrder.state.steps["review"]?.phase); // "skipped"

// $400 is reviewed by a person before it is charged.
const asked = await runtime.run(orderWorkflow, {
  input: { id: "A-2", cents: 40_000, channels: ["email"] },
});
console.log(asked.gates[0]?.request); // {"input": "Order A-2 for $400.00"}
await runtime.answer(asked.gates[0], {
  content: "Approved.",
  principal: "pat",
});
await runtime.run(asked.runId);
await runtime.push(asked.runId, paymentSettled("ch_A-2", "evt_2"));
console.log((await runtime.run(asked.runId)).output); // {"reply": "Thanks for the order!", "told": ["told by email"]}

// An order for nothing stops at validate. The Rust says why, and the run
// fails.
const emptyOrder = await runtime.run(orderWorkflow, {
  input: { id: "A-3", cents: 0, channels: ["email"] },
});
console.log(emptyOrder.error); // {"message": "step validate: order A-3 is for nothing", "code": "compute-function"}
