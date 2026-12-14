import { expect, test } from "bun:test";
import {
  context,
  live,
  secretsCases,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import {
  createSecretsInfisical,
  type SecretsInfisicalOptions,
} from "./index.ts";

const VALUE = "sk_live_hunter2-infisical";
const TOKEN = "st.machine-token";

interface Seen {
  url: string;
  auth: string | null;
}

// Answers like Infisical's raw-secret endpoint, recording each request.
function infisical(answer: () => Response | Promise<Response>): {
  fetch: Fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: (url, init = {}) => {
      seen.push({
        url,
        auth: new Headers(init.headers).get("authorization"),
      });
      return Promise.resolve(answer());
    },
  };
}
const secretBody = (version: number): Response =>
  Response.json({
    secret: { secretKey: "STRIPE_KEY", secretValue: VALUE, version },
  });

const make = (fetch: Fetch): ReturnType<typeof createSecretsInfisical> =>
  createSecretsInfisical({
    // A secrets adapter only seals.
    crypto: specCrypto(["seal"]),
    token: TOKEN,
    baseUrl: "https://vault.example.test/",
    projectId: "proj-1",
    environment: "prod",
    handles: {
      stripe: { path: "/billing", key: "STRIPE_KEY", allow: ["agent-a"] },
    },
    fetch,
  } satisfies SecretsInfisicalOptions);

conformance(
  "secrets-infisical",
  () =>
    Promise.resolve({
      port: make(infisical(() => secretBody(1)).fetch),
    }),
  secretsCases,
  { agent: "agent-a", handle: "stripe" },
);

test("secrets-infisical resolve reads the secret from Infisical REST v3 by project, environment and path, and reports its version [adapter.secrets.infisical.rest]", async () => {
  const api = infisical(() => secretBody(7));
  const result = await make(api.fetch).resolve(
    { handle: "stripe", agent: "agent-a" },
    context(),
    live(),
  );
  expect(result).toEqual({
    ok: true,
    output: { credentialId: "stripe", version: "7" },
  });
  expect(api.seen).toEqual([
    {
      url: "https://vault.example.test/api/v3/secrets/raw/STRIPE_KEY?workspaceId=proj-1&environment=prod&secretPath=%2Fbilling",
      auth: `Bearer ${TOKEN}`,
    },
  ]);
});

// Statuses, the network and aborts are the kit's `fetchJson`; what is the
// adapter's own is its 404 and the answer's shape.
const failures: [string, () => Response, string][] = [
  [
    "401 [adapter.secrets.infisical.refused#unauthorized]",
    () => new Response("no", { status: 401 }),
    "unauthorized",
  ],
  [
    "403 [adapter.secrets.infisical.refused#unauthorized]",
    () => new Response("no", { status: 403 }),
    "unauthorized",
  ],
  [
    "404 [adapter.secrets.infisical.refused#not-found]",
    () => new Response("gone", { status: 404 }),
    "not-found",
  ],
  [
    "a body without a value",
    () => Response.json({ secret: {} }),
    "provider-error",
  ],
];

test.each(failures)(
  "%s is classified and names neither token nor value [adapter.convention.secret]",
  async (_name, answer, code) => {
    const result = await make(infisical(answer).fetch).resolve(
      { handle: "stripe", agent: "agent-a" },
      context(),
      live(),
    );
    expect(result.ok || [result.error.code, result.error.retryable]).toEqual([
      code,
      false,
    ]);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain(VALUE);
  },
);
