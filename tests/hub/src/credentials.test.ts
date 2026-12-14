// The credentials a hub is configured with (rules `hub.auth.*`), checked when the
// hub is made and refused with what to change and never the secret. Which
// token or digest a hub takes is data (conformance hub/http-credentials.jsonl).

import { expect, test } from "bun:test";
import { createHub, type HubTokens } from "@corbits-experimental/core-hub";
import { memoryPorts } from "./index.ts";

// SHA-256 over each token's UTF-8, as `sha256-` and lowercase hex.
const DIGESTS = [
  {
    token: "op",
    sha256:
      "sha256-037aeaeaf4bbf26ddabe7256a8294dc52da48d575a1247b5c2598c47de7aebab",
  },
  {
    token: "pässwörd",
    sha256:
      "sha256-46970bef70aced8123f0d5d094717e2a5cd412041e03b26376049fe65b2834a4",
  },
  {
    token: "executor-token-0123456789",
    sha256:
      "sha256-41e305e3631630fb57c39f2201d6f9187bea96b20b454057c41d046a8739477c",
  },
] as const;

const hubWith = (tokens: HubTokens) =>
  createHub({ ports: memoryPorts(), tokens });

const SECRET = "a-secret-never-echoed";
const executor = { id: "worker", token: SECRET, serves: ["*"] };

test.each([
  [
    'an executor with no `serves`, which must be given, `["*"]` to serve every director [hub.auth.executor.serves]',
    { executor: [{ id: "worker", token: SECRET }] },
    'tokens.executor[0] (worker) needs serves: list the directors whose runs it runs, or ["*"] for every one',
  ],
  [
    "an executor serving nothing",
    { executor: [{ ...executor, serves: [] }] },
    "tokens.executor[0] (worker) needs serves",
  ],
  [
    "an executor whose `id` is not a name [hub.auth.executor.id]",
    { executor: [{ ...executor, id: "Worker" }] },
    'tokens.executor[0].id: "Worker" is not a name',
  ],
  [
    "an executor whose `id` is `hub`, the hub's own [hub.auth.executor.id]",
    { executor: [{ ...executor, id: "hub" }] },
    '"hub" is the hub\'s own actor: give the executor another id',
  ],
  [
    "a pattern with a wildcard inside it",
    { executor: [{ ...executor, serves: ["device/*/relay"] }] },
    'tokens.executor[0].serves: "device/*/relay" is not a pattern',
  ],
  [
    "a bad spawns pattern",
    { executor: [{ ...executor, spawns: ["Coder"] }] },
    'tokens.executor[0].spawns: "Coder" is not a pattern',
  ],
  [
    "a scope that is not labels",
    { executor: [{ ...executor, scope: { tenant: 3 } }] },
    "tokens.executor[0].scope:",
  ],
  [
    "a row with a `token` and a `sha256` both [hub.auth.tokens.row]",
    { executor: [{ ...executor, sha256: DIGESTS[0].sha256 }] },
    "tokens.executor[0] needs a token or a sha256, and only one",
  ],
  [
    "a row with neither a `token` nor a `sha256` [hub.auth.tokens.row]",
    { operator: [{ id: "op" }] },
    "tokens.operator[0] needs a token or a sha256, and only one",
  ],
  [
    "an empty token",
    { operator: [{ id: "op", token: "" }] },
    "tokens.operator[0]'s token must be a string that is not empty",
  ],
  [
    "a `sha256` that is not `sha256-` and 64 lowercase hex digits [hub.auth.tokens.digest]",
    { operator: [{ id: "op", sha256: `sha256-${SECRET}` }] },
    "tokens.operator[0]'s sha256 must be one or two digests",
  ],
  [
    "a `sha256` of three digests, more than the two a rotation takes [hub.auth.tokens.digest]",
    { operator: [{ id: "op", sha256: DIGESTS.map((d) => d.sha256) }] },
    "tokens.operator[0]'s sha256 must be one or two digests",
  ],
  [
    "an operator whose erase is not true [hub.auth.operator.row]",
    { operator: [{ id: "op", token: SECRET, erase: false }] },
    "tokens.operator[0].erase must be true, or left out",
  ],
  [
    "an operator row with no `id` [hub.auth.tokens.row]",
    { operator: [{ token: SECRET }] },
    "tokens.operator[0] needs an id",
  ],
  [
    "two executors with one id",
    { executor: [executor, { ...executor, token: "another" }] },
    "tokens.executor[1]: executor worker is configured twice",
  ],
  [
    "two credentials with one secret",
    { operator: [{ id: "op", token: SECRET }], executor: [executor] },
    "tokens.executor[0] has the secret of another credential",
  ],
])(
  "`createHub` checks each row of `tokens` and throws, its error naming the row and what to change and never the secret, given %s [hub.auth.tokens.checked][hub.auth.tokens.error]",
  (_case, tokens, message) => {
    let thrown: unknown;
    try {
      hubWith(tokens as HubTokens);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain(message);
    expect((thrown as Error).message).not.toContain(SECRET.slice(9));
  },
);
