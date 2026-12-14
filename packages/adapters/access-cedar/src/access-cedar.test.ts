import { expect, test } from "bun:test";
import { accessCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createAccessCedar } from "./index.ts";

const POLICIES = `
@id("readers")
permit(principal in Group::"readers", action == Action::"read", resource);

@id("writes-need-approval") @ask
permit(principal, action == Action::"write", resource);

@id("no-secrets")
forbid(principal, action, resource == Resource::"secret");

@id("business-hours")
permit(principal == Principal::"bot", action == Action::"deploy", resource)
when { context.hour >= 9 && context.hour < 17 };
`;

const ENTITIES = [
  {
    uid: { type: "Principal", id: "alice" },
    attrs: {},
    parents: [{ type: "Group", id: "readers" }],
  },
];

conformance(
  "access-cedar",
  () =>
    Promise.resolve({
      port: createAccessCedar({ policies: POLICIES, entities: ENTITIES }),
    }),
  accessCases,
  {
    allowed: { agent: "alice", action: "read", resource: "doc" },
    denied: { agent: "alice", action: "read", resource: "secret" },
  },
);

test.each([
  ["unparseable policies", "permit(principal"],
  [
    "a duplicate @id",
    `@id("x") permit(principal, action, resource);\n@id("x") permit(principal, action, resource);`,
  ],
])("%s fail at construction", (_name, policies) => {
  expect(() => createAccessCedar({ policies })).toThrow("cedar policies");
});
