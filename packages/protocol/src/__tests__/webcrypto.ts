// A WebCrypto Crypto adapter, enough to prove the crypto suite: raw public
// keys, PKCS#8 private keys, envelopes as the crypto port specifies.

import { specCrypto } from "../conformance/stepped/envelope.ts";
import type { Crypto } from "../index.ts";
import { guarded } from "./guarded.ts";

const { subtle } = crypto;
const ED25519 = { name: "Ed25519" };

const b64 = (bytes: ArrayBuffer): string => new Uint8Array(bytes).toBase64();
const bytes = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.fromBase64(text);

async function pair(
  algorithm: { name: string },
  usages: ("sign" | "verify")[],
) {
  const keys = (await subtle.generateKey(
    algorithm,
    true,
    usages,
  )) as CryptoKeyPair;
  return {
    publicKey: b64(await subtle.exportKey("raw", keys.publicKey)),
    privateKey: b64(await subtle.exportKey("pkcs8", keys.privateKey)),
  };
}

function importKey(
  format: "raw" | "pkcs8",
  key: string,
  algorithm: { name: string },
  usages: ("sign" | "verify")[],
): Promise<CryptoKey> {
  return subtle.importKey(format, bytes(key), algorithm, false, usages);
}

export function webCrypto(): Crypto {
  const recipe = specCrypto();
  return {
    generateSigningKeyPair: guarded(() => pair(ED25519, ["sign", "verify"])),
    generateSealingKeyPair: guarded(() => recipe.generateSealingKeyPair()),
    sign: guarded(async ({ privateKey, content }) => {
      const key = await importKey("pkcs8", privateKey, ED25519, ["sign"]);
      return new Uint8Array(await subtle.sign(ED25519, key, content.slice()));
    }),
    verify: guarded(async ({ publicKey, content, signature }) => {
      const key = await importKey("raw", publicKey, ED25519, ["verify"]);
      return subtle.verify(ED25519, key, signature.slice(), content.slice());
    }),
    seal: guarded((req) => recipe.seal(req)),
    open: guarded((req) => recipe.open(req)),
  };
}
