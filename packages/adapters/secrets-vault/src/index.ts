import {
  createSecretsFromStore,
  fetchJson,
  unexpectedAnswer,
  type Fetch,
  type StoredSecret,
} from "@corbits-experimental/core-adapter-kit";
import {
  failed,
  type Crypto,
  type PortResult,
  type Secrets,
} from "@corbits-experimental/core-protocol";

export interface VaultHandle {
  // The secret's path under the mount, and the key within its data.
  path: string;
  key: string;
  // Agents that may resolve this handle or have it sealed.
  allow: readonly string[];
}

export interface SecretsVaultOptions {
  crypto: Crypto;
  // The Vault address, e.g. https://vault.example.com:8200.
  address: string;
  // Sent only as the X-Vault-Token header.
  token: string;
  // The KV v2 mount; default `secret`.
  mount?: string;
  // Sent as X-Vault-Namespace (Vault Enterprise, HCP).
  namespace?: string;
  // Keyed by handle, which is also the credential id.
  handles: Readonly<Record<string, VaultHandle>>;
  fetch?: Fetch;
}

interface KvAnswer {
  data?: {
    data?: Record<string, unknown> | null;
    metadata?: { version?: unknown };
  };
}

// The key's value and the secret's version out of a KV v2 read. A key the
// secret does not hold is not found, as a missing secret is.
function storedOf(body: unknown, key: string): PortResult<StoredSecret> {
  const { data, metadata } = (body as KvAnswer).data ?? {};
  const value = data?.[key];
  if (typeof metadata?.version !== "number") return unexpectedAnswer("vault");
  if (value === undefined) {
    return failed({
      message: `no key ${key}`,
      code: "not-found",
      retryable: false,
    });
  }
  return {
    ok: true,
    output: {
      value: typeof value === "string" ? value : JSON.stringify(value),
      version: String(metadata.version),
    },
  };
}

// The secrets port over HashiCorp Vault's KV v2 engine: `GET
// /v1/{mount}/data/{path}`, whose current version is the credential's.
export function createSecretsVault(options: SecretsVaultOptions): Secrets {
  const send = options.fetch ?? ((url, init) => fetch(url, init));
  const base = `${options.address.replace(/\/+$/u, "")}/v1/${options.mount ?? "secret"}/data`;
  const headers = {
    "x-vault-token": options.token,
    ...(options.namespace === undefined
      ? {}
      : { "x-vault-namespace": options.namespace }),
  };
  return createSecretsFromStore({
    crypto: options.crypto,
    handles: options.handles,
    async read({ path, key }, signal) {
      const segments = path
        .split("/")
        .filter(Boolean)
        .map((part) => encodeURIComponent(part));
      const fetched = await fetchJson(
        {
          service: "vault",
          fetch: send,
          url: `${base}/${segments.join("/")}`,
          init: { headers },
          codes: { 404: "not-found" },
        },
        signal,
      );
      return fetched.ok ? storedOf(fetched.output, key) : fetched;
    },
  });
}
