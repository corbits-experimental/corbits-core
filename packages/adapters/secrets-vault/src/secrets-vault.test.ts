import { expect, test } from "bun:test";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import {
  context,
  live,
  secretsCases,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createSecretsVault, type SecretsVaultOptions } from "./index.ts";

const VALUE = "sk_live_hunter2-vault";
const TOKEN = "hvs.vault-token";
const stripe = "stripe";

interface Seen {
  url: string;
  token: string | null;
  namespace: string | null;
}

// Answers like Vault's KV v2 read, recording each request.
function vault(answer: () => Response | Promise<Response>): {
  fetch: Fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: (url, init = {}) => {
      const headers = new Headers(init.headers);
      seen.push({
        url,
        token: headers.get("x-vault-token"),
        namespace: headers.get("x-vault-namespace"),
      });
      return Promise.resolve(answer());
    },
  };
}
const kv = (version: number, data: Record<string, unknown>) =>
  Response.json({ data: { data, metadata: { version } } });

const make = (fetch: Fetch, extra: Partial<SecretsVaultOptions> = {}) =>
  createSecretsVault({
    // A secrets adapter only seals.
    crypto: specCrypto(["seal"]),
    address: "https://vault.example.test:8200/",
    token: TOKEN,
    handles: {
      stripe: { path: "billing/stripe", key: "api_key", allow: ["agent-a"] },
    },
    fetch,
    ...extra,
  });

conformance(
  "secrets-vault",
  () =>
    Promise.resolve({
      port: make(vault(() => kv(1, { api_key: VALUE })).fetch),
    }),
  secretsCases,
  { agent: "agent-a", handle: stripe },
);

test("secrets-vault resolve reads Vault KV v2 by mount, path and key, with `X-Vault-Token` and the namespace given, and reports the KV version as the credential's [adapter.secrets.vault.kv]", async () => {
  const api = vault(() => kv(7, { api_key: VALUE }));
  const secrets = make(api.fetch, { mount: "kv", namespace: "team-a" });
  expect(
    await secrets.resolve(
      { handle: stripe, agent: "agent-a" },
      context(),
      live(),
    ),
  ).toEqual({
    ok: true,
    output: { credentialId: "stripe", version: "7" },
  });
  expect(api.seen).toEqual([
    {
      url: "https://vault.example.test:8200/v1/kv/data/billing/stripe",
      token: TOKEN,
      namespace: "team-a",
    },
  ]);
});

// Statuses, the network and aborts are the kit's `fetchJson`; what is the
// adapter's own is its 404 and the KV v2 answer's shape.
const failures: [string, () => Response, string][] = [
  ["404", () => new Response("{}", { status: 404 }), "not-found"],
  [
    "a secret without the key [adapter.secrets.vault.no-key]",
    () => kv(1, { other: VALUE }),
    "not-found",
  ],
  [
    "a body without a version",
    () => Response.json({ data: { data: { api_key: VALUE } } }),
    "provider-error",
  ],
];

test.each(failures)(
  "%s is classified and names neither token nor value [adapter.convention.secret]",
  async (_name, answer, code) => {
    const result = await make(vault(answer).fetch).resolve(
      { handle: stripe, agent: "agent-a" },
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
