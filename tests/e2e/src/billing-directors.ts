// The DIRECTORS module of worker-app.test.ts: an isolated agent whose tool
// reads the credential its agent names, and carries its handler, so the
// module exports no tools of its own.

import { agent, tool } from "@corbits-experimental/core";
import type { ModelReply } from "@corbits-experimental/core/testing";

export const SECRET = "sk-live-from-the-env-map-0123";

const invoices = tool({
  name: "invoices",
  description: "Open invoices.",
  run: (_input, { credential }) =>
    credential("apiKey") === SECRET ? "INV-7" : "no key",
});

export const directors = {
  billing: agent({
    name: "billing",
    instructions: "Answer questions about invoices.",
    tools: [invoices],
    isolation: { credentials: { apiKey: "billing-api-key" } },
  }),
};

export const script: readonly ModelReply[] = [
  invoices.calls(),
  "One open invoice.",
];
