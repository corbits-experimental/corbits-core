// An adapter is an object of async functions that take and return protocol
// types. This one fills the access port: it allows each agent the actions
// listed for it and denies the rest. The protocol package has conformance
// cases for each port, and an adapter is conformant when its port's cases
// pass. `runCases` runs them anywhere, not only under a test runner. Its
// last argument gives the cases one request to allow and one to deny.

import { aborted, type Access } from "@corbits-experimental/core-protocol";
import {
  accessCases,
  runCases,
} from "@corbits-experimental/core-protocol/conformance";

function createAccessAllowList(
  allowedActions: Record<string, string[]>,
): Access {
  return {
    decide: async ({ agent, action }, _context, signal) => {
      // A port answers an aborted signal with a failure instead of throwing,
      // and one of the cases checks that.
      if (signal.aborted) return aborted();
      const isAllowed = allowedActions[agent]?.includes(action);
      return { ok: true, output: { decision: isAllowed ? "allow" : "deny" } };
    },
  };
}

const report = await runCases(
  accessCases,
  async () => ({
    port: createAccessAllowList({ "agent:clerk": ["tool:read"] }),
  }),
  {
    allowed: {
      agent: "agent:clerk",
      action: "tool:read",
      resource: "run:1",
    },
    denied: {
      agent: "agent:clerk",
      action: "tool:delete",
      resource: "run:1",
    },
  },
);

console.log(
  report.map(({ name, ok }) => `${ok ? "ok" : "FAILED"} ${name}`).join("\n"),
); // "ok an allowed request is allowed\nok a denied request is denied\nok a request no rule matches is denied\nok decide is idempotent: a repeat answers the same\nok decide with an aborted signal is an aborted Failure"
