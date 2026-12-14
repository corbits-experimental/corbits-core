import { accessCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createAccessGrants } from "./index.ts";

// What a policy decides is data (the conformance corpus's
// adapters/access-grants.jsonl, run by tests/adapters).

conformance(
  "access-grants",
  () =>
    Promise.resolve({
      port: createAccessGrants({
        rules: [
          {
            id: "read",
            agent: "agent:alice",
            action: "tool:read",
            resource: "doc:*",
            decision: "allow",
          },
          {
            id: "no-delete",
            action: "tool:delete",
            resource: "*",
            decision: "deny",
          },
        ],
      }),
    }),
  accessCases,
  {
    allowed: { agent: "agent:alice", action: "tool:read", resource: "doc:1" },
    denied: { agent: "agent:alice", action: "tool:delete", resource: "doc:1" },
  },
);
