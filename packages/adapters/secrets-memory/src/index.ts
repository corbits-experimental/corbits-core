import { createSecretsFromStore } from "@corbits-experimental/core-adapter-kit";
import type { Crypto, Secrets } from "@corbits-experimental/core-protocol";

export interface SecretEntry {
  credentialId: string;
  version: string;
  material: Uint8Array;
  // Agents that may resolve this handle or have it sealed, `"*"` for
  // any; anyone else is refused.
  allow: readonly string[];
}

export interface SecretsMemoryOptions {
  crypto: Crypto;
  // Keyed by handle.
  entries: Readonly<Record<string, SecretEntry>>;
}

export function createSecretsMemory(options: SecretsMemoryOptions): Secrets {
  return createSecretsFromStore({
    crypto: options.crypto,
    handles: options.entries,
    read: ({ material, version }) =>
      Promise.resolve({ ok: true, output: { value: material, version } }),
  });
}
