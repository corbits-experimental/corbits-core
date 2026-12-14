import {
  createSecretsFromStore,
  fetchJson,
  unexpectedAnswer,
  type Fetch,
  type StoredSecret,
} from "@corbits-experimental/core-adapter-kit";
import type {
  Crypto,
  PortResult,
  Secrets,
} from "@corbits-experimental/core-protocol";

export interface InfisicalHandle {
  // The secret's folder and its name there.
  path: string;
  key: string;
  // Agents that may resolve this handle or have it sealed.
  allow: readonly string[];
}

export interface SecretsInfisicalOptions {
  crypto: Crypto;
  // A machine identity access token; sent only as the bearer header.
  token: string;
  baseUrl?: string;
  projectId: string;
  environment: string;
  // Keyed by handle, which is also the credential id.
  handles: Readonly<Record<string, InfisicalHandle>>;
  fetch?: Fetch;
}

// The value and version out of Infisical's answer.
function storedOf(body: unknown): PortResult<StoredSecret> {
  const secret = (
    body as { secret?: { secretValue?: unknown; version?: unknown } }
  ).secret;
  if (
    typeof secret?.secretValue !== "string" ||
    (typeof secret.version !== "number" && typeof secret.version !== "string")
  ) {
    return unexpectedAnswer("infisical");
  }
  return {
    ok: true,
    output: { value: secret.secretValue, version: String(secret.version) },
  };
}

// The secrets port over Infisical's `GET /api/v3/secrets/raw/{secretName}`;
// a 404 is a secret that is not there.
export function createSecretsInfisical(
  options: SecretsInfisicalOptions,
): Secrets {
  const send = options.fetch ?? ((url, init) => fetch(url, init));
  const base = (options.baseUrl ?? "https://app.infisical.com").replace(
    /\/+$/u,
    "",
  );
  const headers = { authorization: `Bearer ${options.token}` };
  return createSecretsFromStore({
    crypto: options.crypto,
    handles: options.handles,
    async read({ path, key }, signal) {
      const query = new URLSearchParams({
        workspaceId: options.projectId,
        environment: options.environment,
        secretPath: path,
      });
      const fetched = await fetchJson(
        {
          service: "infisical",
          fetch: send,
          url: `${base}/api/v3/secrets/raw/${encodeURIComponent(key)}?${query}`,
          init: { headers },
          codes: { 404: "not-found" },
        },
        signal,
      );
      return fetched.ok ? storedOf(fetched.output) : fetched;
    },
  });
}
