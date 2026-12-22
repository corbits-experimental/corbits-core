// The scheme a hub conversation's hub seals its logs with: SHA-256 links,
// and with `signs` a proof of each by a key made for the row.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import type { IntegrityScheme } from "@corbits-experimental/core-protocol";

export async function schemeOf(
  how: "links" | "signs",
): Promise<IntegrityScheme> {
  const crypto = createCryptoWebcrypto();
  if (how === "links") return createIntegritySha256({ crypto });
  const signingKey = await crypto.generateSigningKeyPair();
  return createIntegritySha256({ crypto, signingKey });
}
