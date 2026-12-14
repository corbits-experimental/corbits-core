import { expect, test } from "bun:test";
import {
  cryptoCases,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createCryptoWebcrypto } from "./index.ts";

conformance(
  "crypto-webcrypto",
  () =>
    Promise.resolve({
      port: createCryptoWebcrypto(),
    }),
  cryptoCases,
);

test("an envelope `seal` makes opens by the specified recipe alone: an ephemeral X25519 key pair, the shared secret with the recipient's key run through HKDF-SHA256 with salt the ephemeral public key's raw bytes and info `intx-seal-v1` to an AES-256-GCM key, a 12-byte iv, random so that two seals of one plaintext differ, and `aad` (UTF-8) as additional data [port.crypto.seal.key][port.crypto.seal.encrypts][adapter.crypto.webcrypto]", async () => {
  const crypto = createCryptoWebcrypto();
  const { publicKey, privateKey } = await crypto.generateSealingKeyPair();
  const envelope = await crypto.seal({
    recipientPublicKey: publicKey,
    plaintext: new TextEncoder().encode("secret"),
    aad: publicKey,
  });
  // Opened by the specified recipe alone, so the adapter cannot drift from
  // the format and still pass.
  const opened = await specCrypto(["open"]).open({
    privateKey,
    envelope,
    aad: publicKey,
  });
  expect(new TextDecoder().decode(opened)).toBe("secret");
  const again = await crypto.seal({
    recipientPublicKey: publicKey,
    plaintext: new TextEncoder().encode("secret"),
    aad: publicKey,
  });
  expect(again).not.toBe(envelope);
  const reader = specCrypto(["open"]);
  const other = reader.open({ privateKey, envelope, aad: "other" });
  expect(other).rejects.toThrow();
});
