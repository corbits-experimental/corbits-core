import { inferenceCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createInferenceAnthropic } from "../index.ts";
import { KEY, replay, request, TEXT_REPLY, TOOL_REPLY } from "./wire.ts";

// The request this adapter sends and how it reads each answer are the
// provider's transcripts (providers/anthropic, run by tests/adapters); here
// the replayed provider answers a request offering tools with the tool call
// and any other with the text, for the inference suite.

const read = { name: "@intx/tools:read", description: "", inputSchema: {} };

conformance(
  "inference-anthropic",
  () =>
    Promise.resolve({
      port: createInferenceAnthropic({
        apiKey: KEY,
        fetch: replay((body) =>
          Array.isArray(body["tools"]) ? TOOL_REPLY : TEXT_REPLY,
        ).fetch,
        defaultModel: "claude-sonnet-4-5",
      }),
    }),
  inferenceCases,
  {
    reply: { input: request, text: "Hello, wörld" },
    toolCall: {
      input: { ...request, tools: [read] },
      name: "@intx/tools:read",
      arguments: { path: "a.txt" },
    },
  },
);
