import { expect, test } from "bun:test";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import {
  accessCases,
  context,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createAccessOpenfga, type AccessOpenfgaOptions } from "./index.ts";

interface Check {
  url: string;
  auth: string | null;
  body: unknown;
}

// Answers like OpenFGA's check endpoint from a set of `user#relation@object`
// tuples, recording each request.
function openfga(tuples: readonly string[]): { fetch: Fetch; seen: Check[] } {
  const seen: Check[] = [];
  const fetch: Fetch = (url, init = {}) => {
    const body = JSON.parse(String(init.body)) as {
      tuple_key: { user: string; relation: string; object: string };
    };
    seen.push({
      url,
      auth: new Headers(init.headers).get("authorization"),
      body,
    });
    const { user, relation, object } = body.tuple_key;
    const allowed = tuples.includes(`${user}#${relation}@${object}`);
    return Promise.resolve(Response.json({ allowed, resolution: "" }));
  };
  return { fetch, seen };
}

const make = (fetch: Fetch, extra: Partial<AccessOpenfgaOptions> = {}) =>
  createAccessOpenfga({
    apiUrl: "https://fga.example.test/",
    storeId: "store-1",
    fetch,
    ...extra,
  });

const request = (tool: string) => ({
  agent: "agent:writer",
  action: `tool:${tool}`,
  resource: "run:r1",
  context: { callId: "c1", arguments: {} },
});

conformance(
  "access-openfga",
  () =>
    Promise.resolve({
      port: make(openfga(["agent:writer#can_call@tool:read"]).fetch),
    }),
  accessCases,
  { allowed: request("read"), denied: request("shell") },
);

test("access-openfga's `toTuple` replaces the mapping, and a request it maps to nothing is denied unasked [adapter.access.openfga.to-tuple]", async () => {
  const server = openfga(["user:alice#reader@doc:1"]);
  const access = make(server.fetch, {
    toTuple: ({ agent, action, resource }) =>
      action === "read"
        ? { user: `user:${agent}`, relation: "reader", object: resource }
        : undefined,
  });
  const decide = (action: string) =>
    access.decide(
      { agent: "alice", action, resource: "doc:1" },
      context(),
      live(),
    );
  expect(await decide("read")).toEqual({
    ok: true,
    output: { decision: "allow" },
  });
  expect(await decide("write")).toEqual({
    ok: true,
    output: { decision: "deny" },
  });
  expect(server.seen).toHaveLength(1);
});
