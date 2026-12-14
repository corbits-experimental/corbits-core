// The DIRECTORS module of worker-app.test.ts: an isolated agent whose tool
// reads the credential its agent names, and carries its handler, so the
// module exports no tools of its own.

import { defineTool } from "@corbits-experimental/core-adapter-kit";
import { callTool } from "@corbits-experimental/core-adapter-inference-scripted";
import { defineAgent } from "@corbits-experimental/core";

export const SECRET = "sk-live-from-the-env-map-0123";

const invoices = defineTool({
  name: "invoices",
  description: "Open invoices.",
  handler: (_args, { credential }) =>
    credential("apiKey") === SECRET ? "INV-7" : "no key",
});

export const directors = {
  billing: defineAgent({
    id: "billing",
    systemPrompt: "Answer questions about invoices.",
    tools: [invoices],
    isolation: { credentials: { apiKey: "billing-api-key" } },
  }),
};

export const script = [callTool("invoices"), "One open invoice."];
