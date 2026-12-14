import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIsolationInprocess } from "@corbits-experimental/core-adapter-isolation-inprocess";
import {
  createSecretsMemory,
  type SecretEntry,
} from "@corbits-experimental/core-adapter-secrets-memory";
import type { Tool } from "@corbits-experimental/core-adapter-kit";
import type { PortContext, Ports } from "@corbits-experimental/core-protocol";

type Sealed = Pick<Ports, "isolation" | "secrets">;

const encoder = new TextEncoder();

// Each credential as the memory adapter holds it, at version 1.
function entries(
  secrets: Readonly<Record<string, string>>,
): Record<string, SecretEntry> {
  return Object.fromEntries(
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
}

// The isolation and secrets defaults: sidecars in this process running the
// same tools as the default tools port, and the credentials `secrets` names.
export function sealed(
  given: Partial<Sealed>,
  tools: (context: PortContext) => readonly Tool[],
  secrets: Readonly<Record<string, string>>,
): Sealed {
  const crypto = createCryptoWebcrypto();
  return {
    isolation: given.isolation ?? createIsolationInprocess({ crypto, tools }),
    secrets:
      given.secrets ??
      createSecretsMemory({ crypto, entries: entries(secrets) }),
  };
}
