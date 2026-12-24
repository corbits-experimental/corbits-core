import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import type { Secrets } from "@corbits-experimental/core-protocol";

const encoder = new TextEncoder();

// The credentials `secrets` names, by their handles, as the memory adapter
// holds them: each at version 1, for any agent.
export function secretsOf(secrets: Readonly<Record<string, string>>): Secrets {
  const entries = Object.fromEntries(
    Object.entries(secrets).map(([handle, value]) => [
      handle,
      {
        credentialId: handle,
        version: "1",
        material: encoder.encode(value),
        allow: ["*"],
      },
    ]),
  );
  return createSecretsMemory({ crypto: createCryptoWebcrypto(), entries });
}
