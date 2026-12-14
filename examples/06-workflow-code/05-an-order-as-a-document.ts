// The order of 04-an-order, stored as a JSON document. A document names a
// module's op or input as `<module>:<name>`, the same spelling its events
// have in the log, and the registry's `modules` must hold it. A receive's
// `where` is named among the registry's functions, as a compute's function
// is. The document does not pin a module version: the registry's module
// decides it, and the hash records it. A document holds no shapes, so it
// cannot declare validate's `returns` as 04-an-order does. The companion
// file writes the same workflow in code without that shape. The document
// loads to the same hash as that workflow and gives 04-an-order's output.
// A document that names an op the registry does not hold is refused.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { loadWorkflow } from "@corbits-experimental/core";
import {
  askReviewer,
  inCode,
  notify,
  payments,
  orderRules,
  writer,
} from "./05-an-order-as-a-document.code.ts";

const storedDocument = `{
  "id": "order",
  "steps": {
    "validate": { "compute": "validate" },
    "draft": {
      "run": "writer",
      "input": { "from": "steps.validate.output.summary" }
    },
    "review": {
      "tool": "ask_reviewer", "after": ["draft"],
      "input": { "from": "steps.validate.output.summary" },
      "when": { "from": "steps.validate.output.review" }
    },
    "charge": {
      "call": "payments:charge", "after": ["draft", "review"],
      "input": { "object": {
        "order": { "from": "steps.validate.output.id" },
        "cents": { "from": "steps.validate.output.cents" }
      } }
    },
    "paid": {
      "receive": "payments:settled",
      "input": { "from": "steps.charge.output.chargeId" },
      "where": "settles", "timeoutMs": 86400000
    },
    "notify": {
      "map": { "tool": "notify" }, "after": ["paid"],
      "input": { "from": "steps.validate.output.channels" },
      "tolerate": 1
    }
  },
  "output": { "object": {
    "reply": { "from": "steps.draft.output" },
    "told": { "from": "steps.notify.output" }
  } }
}`;
const registry = {
  directors: [writer],
  modules: [payments],
  functions: orderRules,
};
const loaded = loadWorkflow(JSON.parse(storedDocument), registry);
console.log(loaded.hash === inCode.hash); // true

await using runtime = createLocalRuntime({
  script: ["Thank you: your kettle is on its way."],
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

// $40, as in 04-an-order: no review, a charge, its payment, and each
// channel told.
const charged = await runtime.run(loaded, {
  input: { id: "A-1", cents: 4000, channels: ["email", "fax", "sms"] },
});
console.log(charged.waitingOn); // "input"
await runtime.push(
  charged.runId,
  payments.inputs.settled({ chargeId: "ch_A-1", paid: true }, { id: "evt_1" }),
);
console.log((await runtime.run(charged.runId)).output); // {"reply": "Thank you: your kettle is on its way.", "told": ["told by email", null, "told by sms"]}

const parsed = JSON.parse(storedDocument) as { steps: Record<string, object> };
const refundStep = { call: "payments:refund" };
try {
  loadWorkflow(
    { ...parsed, steps: { ...parsed.steps, charge: refundStep } },
    registry,
  );
} catch (error) {
  console.log((error as Error).message); // "workflow order: step charge: names the op payments:refund, which the registry does not hold; it holds payments:charge"
}
