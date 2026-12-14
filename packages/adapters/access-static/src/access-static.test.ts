import { expect, test } from "bun:test";
import { accessCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { allowAll, createAccessStatic } from "./index.ts";

conformance(
  "access-static",
  () =>
    Promise.resolve({
      port: createAccessStatic({
        rules: [
          {
            agent: "agent:alice",
            action: "tool:read",
            resource: "doc:1",
            decision: "allow",
          },
          {
            agent: "agent:alice",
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

test("access-static throws at construction on a pattern that is no access word pattern (`tool:lookup_*`), naming the rule and the field [adapter.access.rule.bad-pattern]", () => {
  expect(() =>
    createAccessStatic({
      rules: [{ action: "tool:lookup_*", resource: "*", decision: "allow" }],
    }),
  ).toThrow(
    'access-static: rule 0 action: "tool:lookup_*" is not a word pattern: a * stands alone',
  );
});

// What a policy decides is data (the conformance corpus's
// adapters/access-static.jsonl, run by tests/adapters); the exported
// `allowAll` rule is this package's own.
test('access-static exports `allowAll` as the rule `{ id: "allow-all", action: "*", resource: "*", decision: "allow" }` [port.access.default][adapter.access.allow-all]', () => {
  expect(allowAll).toEqual({
    id: "allow-all",
    action: "*",
    resource: "*",
    decision: "allow",
  });
});
